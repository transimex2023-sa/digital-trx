import { describe, it, expect } from 'vitest';
import { buildDailyCashierReport, isValidIsoDay } from './cashier.daily-report';

describe('cashier.daily-report', () => {
  it('valide strictement les dates AAAA-MM-JJ', () => {
    expect(isValidIsoDay('2026-11-13')).toBe(true);
    expect(isValidIsoDay('2026-02-30')).toBe(false);
    expect(isValidIsoDay('13/11/2026')).toBe(false);
    expect(isValidIsoDay('')).toBe(false);
  });

  it('calcule report, recettes, dépenses et solde final de la caisse principale', () => {
    const report = buildDailyCashierReport({
      date: '2026-11-13',
      journal: { id: 'j-1', name: 'Caisse principale', prefix: 'CSH1' },
      openingBalance: 1000,
      rows: [
        { id: 'a', date: '2026-11-13', libelle: 'Approvisionnement', montant: 500, category: 'entree', piece_comptable: 'CSH1/2026/00001' },
        { id: 'b', date: '2026-11-13', libelle: 'Carburant', montant: -200, category: 'sortie', no_dossier: 'D-1' },
        { id: 'c', date: '2026-11-13', libelle: 'Péage', montant: '-50.5', category: 'sortie' },
      ],
    });

    expect(report.title).toBe('CAISSE TRX du 13/11/2026');
    expect(report.journalId).toBe('native-caisse-principal');
    expect(report.reportSolde).toBe(1000);
    expect(report.recettes.map((r) => r.id)).toEqual(['a']);
    expect(report.totalRecettes).toBe(500);
    expect(report.totalApresRecettes).toBe(1500);
    expect(report.depenses.map((r) => r.montant)).toEqual([200, 50.5]);
    expect(report.totalDepenses).toBe(250.5);
    expect(report.soldeFinal).toBe(1249.5);
    expect(report.depenses[0]).toMatchObject({ date: '13/11/2026', noDossier: 'D-1', category: 'sortie' });
  });

  it('produit un rapport vide cohérent sans opération du jour', () => {
    const report = buildDailyCashierReport({
      date: '2026-01-02',
      journal: { id: 'bank-1', name: 'Banque BCPME', prefix: 'BNK1' },
      openingBalance: -75,
      rows: [],
    });
    expect(report.title).toBe('Banque BCPME du 02/01/2026');
    expect(report.journalId).toBe('bank-1');
    expect(report.soldeFinal).toBe(-75);
    expect(report.recettes).toEqual([]);
    expect(report.depenses).toEqual([]);
  });
});
