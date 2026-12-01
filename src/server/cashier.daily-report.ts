import express from 'express';
import { getSupabaseAdmin } from './auth';
import { requestHasPermission } from './access-control';
import type {
  DailyCashierReport,
  DailyCashierReportItem,
} from '../app/core/models/cashier-transaction.model';

/**
 * Rapport journalier de caisse (GET /api/cahier/operations/daily-report?date=YYYY-MM-DD&journalId=...)
 *
 * - Seules les opérations comptabilisées (status = 'posted') sont prises en compte.
 * - REPORT SOLDE = somme des opérations comptabilisées strictement antérieures à la date.
 * - Caisse principale (CSH1) : table cashier_transactions (journal CSH1 ou sans journal),
 *   même périmètre que la RPC get_cashier_summary.
 * - Autre journal : table journal_entries, réservé aux détenteurs de journal_entries.read.
 */

const NATIVE_JOURNAL_ALIASES = new Set(['', 'native-caisse-principal', 'CSH1']);
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const ISO_DAY_PATTERN = /^(\d{4})-(\d{2})-(\d{2})$/;
const PAGE_SIZE = 1000;
const MAX_ROWS = 500_000;

export interface DailyReportSourceRow {
  id: string;
  date: string;
  libelle: string | null;
  no_dossier?: string | null;
  piece_comptable?: string | null;
  partenaire?: string | null;
  service?: string | null;
  montant: number | string;
  category: string | null;
}

interface DailyReportJournal {
  id: string;
  name: string;
  prefix: string;
}

export const isValidIsoDay = (value: string): boolean => {
  const match = ISO_DAY_PATTERN.exec(value);
  if (!match) return false;
  const [, y, m, d] = match.map(Number);
  const parsed = new Date(Date.UTC(y, m - 1, d));
  return parsed.getUTCFullYear() === y && parsed.getUTCMonth() === m - 1 && parsed.getUTCDate() === d;
};

const toDisplayDate = (isoDay: string): string => {
  const [y, m, d] = isoDay.slice(0, 10).split('-');
  return `${d}/${m}/${y}`;
};

const roundAmount = (value: number): number => Math.round(value * 100) / 100;

const toAmount = (value: unknown): number => {
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : 0;
};

const isIncome = (row: DailyReportSourceRow): boolean =>
  row.category === 'entree' || (row.category !== 'sortie' && toAmount(row.montant) > 0);

export const buildDailyCashierReport = (params: {
  date: string;
  journal: DailyReportJournal;
  openingBalance: number;
  rows: DailyReportSourceRow[];
}): DailyCashierReport => {
  const { date, journal, rows } = params;
  const displayDate = toDisplayDate(date);

  const toItem = (row: DailyReportSourceRow): DailyCashierReportItem => ({
    id: row.id,
    date: toDisplayDate(String(row.date)),
    libelle: row.libelle || '',
    noDossier: row.no_dossier ?? null,
    pieceComptable: row.piece_comptable ?? null,
    partenaire: row.partenaire ?? null,
    service: row.service ?? null,
    montant: Math.abs(toAmount(row.montant)),
    category: isIncome(row) ? 'entree' : 'sortie',
  });

  const recettes = rows.filter(isIncome).map(toItem);
  const depenses = rows.filter((row) => !isIncome(row)).map(toItem);

  const reportSolde = roundAmount(params.openingBalance);
  const totalRecettes = roundAmount(recettes.reduce((sum, item) => sum + item.montant, 0));
  const totalDepenses = roundAmount(depenses.reduce((sum, item) => sum + item.montant, 0));
  const totalApresRecettes = roundAmount(reportSolde + totalRecettes);

  return {
    date,
    displayDate,
    title: `${journal.prefix === 'CSH1' ? 'CAISSE TRX' : journal.name} du ${displayDate}`,
    journalId: journal.prefix === 'CSH1' ? 'native-caisse-principal' : journal.id,
    journalName: journal.name,
    journalPrefix: journal.prefix,
    reportSolde,
    recettes,
    totalRecettes,
    totalApresRecettes,
    depenses,
    totalDepenses,
    soldeFinal: roundAmount(totalApresRecettes - totalDepenses),
  };
};

interface ScopedQuery extends PromiseLike<{ data: unknown[] | null; error: { message: string } | null }> {
  lt(column: string, value: string): ScopedQuery;
  eq(column: string, value: string): ScopedQuery;
  order(column: string, options: { ascending: boolean; nullsFirst?: boolean }): ScopedQuery;
  range(from: number, to: number): ScopedQuery;
  limit(count: number): ScopedQuery;
}

type ScopedQueryFactory = (columns: string) => ScopedQuery;

const asScopedQuery = (query: unknown): ScopedQuery => query as ScopedQuery;

const sumOpeningBalance = async (scoped: ScopedQueryFactory, date: string): Promise<number> => {
  let total = 0;
  for (let offset = 0; offset < MAX_ROWS; offset += PAGE_SIZE) {
    const { data, error } = await scoped('id, montant')
      .lt('date', date)
      .order('id', { ascending: true })
      .range(offset, offset + PAGE_SIZE - 1);
    if (error) throw new Error(error.message);
    const page = (data || []) as { montant: unknown }[];
    total += page.reduce((sum, row) => sum + toAmount(row.montant), 0);
    if (page.length < PAGE_SIZE) return total;
  }
  throw new Error('Volume d’opérations trop important pour calculer le report de solde.');
};

export const getDailyCashierReportHandler = async (req: express.Request, res: express.Response): Promise<void> => {
  const adminClient = getSupabaseAdmin();
  if (!adminClient) {
    res.status(503).json({ error: 'Service Supabase non configuré sur le serveur.' });
    return;
  }

  const date = typeof req.query['date'] === 'string' ? req.query['date'].trim() : '';
  if (!isValidIsoDay(date)) {
    res.status(400).json({ error: 'Veuillez fournir une date valide au format AAAA-MM-JJ.' });
    return;
  }

  const rawJournalId = req.query['journalId'] ?? req.query['journal_id'];
  const journalParam = typeof rawJournalId === 'string' ? rawJournalId.trim() : '';
  const isNative = NATIVE_JOURNAL_ALIASES.has(journalParam);

  if (!isNative && !UUID_PATTERN.test(journalParam)) {
    res.status(400).json({ error: 'Identifiant de journal invalide.' });
    return;
  }

  try {
    let journal: DailyReportJournal;
    let scoped: ScopedQueryFactory;

    const { data: nativeJournal, error: nativeError } = await adminClient
      .from('journals')
      .select('id, name, sequence_prefix')
      .eq('sequence_prefix', 'CSH1')
      .maybeSingle();
    if (nativeError) throw new Error(nativeError.message);

    const targetsNative = isNative || (nativeJournal?.id && nativeJournal.id === journalParam);

    if (targetsNative) {
      const nativeId = nativeJournal?.id as string | undefined;
      journal = {
        id: nativeId || 'native-caisse-principal',
        name: nativeJournal?.name || 'Caisse principale',
        prefix: 'CSH1',
      };
      scoped = (columns) => {
        const query = adminClient
          .from('cashier_transactions')
          .select(columns)
          .eq('status', 'posted');
        return asScopedQuery(nativeId
          ? query.or(`journal_id.is.null,journal_id.eq.${nativeId}`)
          : query.is('journal_id', null));
      };
    } else {
      if (!requestHasPermission(req, 'journal_entries.read')) {
        res.status(403).json({ error: 'Permission insuffisante pour consulter ce journal.' });
        return;
      }
      const { data: customJournal, error: journalError } = await adminClient
        .from('journals')
        .select('id, name, sequence_prefix')
        .eq('id', journalParam)
        .maybeSingle();
      if (journalError) throw new Error(journalError.message);
      if (!customJournal) {
        res.status(404).json({ error: 'Journal introuvable.' });
        return;
      }
      journal = { id: customJournal.id, name: customJournal.name, prefix: customJournal.sequence_prefix };
      scoped = (columns) => asScopedQuery(adminClient
        .from('journal_entries')
        .select(columns)
        .eq('journal_id', customJournal.id)
        .eq('status', 'posted'));
    }

    const [openingBalance, dayResult] = await Promise.all([
      sumOpeningBalance(scoped, date),
      scoped('id, date, libelle, no_dossier, piece_comptable, partenaire, service, montant, category, created_at')
        .eq('date', date)
        .order('piece_comptable', { ascending: true, nullsFirst: false })
        .order('created_at', { ascending: true })
        .limit(5000),
    ]);
    if (dayResult.error) throw new Error(dayResult.error.message);

    const report = buildDailyCashierReport({
      date,
      journal,
      openingBalance,
      rows: (dayResult.data || []) as unknown as DailyReportSourceRow[],
    });

    res.setHeader('Cache-Control', 'no-store');
    res.json({ success: true, report });
  } catch (err: unknown) {
    console.error('Erreur getDailyCashierReportHandler:', err instanceof Error ? err.message : err);
    res.status(500).json({ error: 'Erreur interne lors de la génération du rapport journalier de caisse.' });
  }
};
