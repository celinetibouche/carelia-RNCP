import assert from 'node:assert/strict'
import test from 'node:test'
import { absenceLength, canCancel, canChangeEndDate, canRecordDocument, formatPeriod } from '../src/absences.ts'

// Date du jour fixée : les résultats ne dépendent pas du jour où l'on lance les tests.
const TODAY = '2026-11-23'

test("une période s'affiche sans répéter le mois ou l'année quand ils sont communs", () => {
  assert.equal(formatPeriod('2026-12-04', '2026-12-04'), '4 décembre 2026')
  assert.equal(formatPeriod('2026-11-18', '2026-11-19'), '18–19 novembre 2026')
  assert.equal(formatPeriod('2026-11-28', '2026-12-02'), '28 novembre – 2 décembre 2026')
  assert.equal(formatPeriod('2026-12-30', '2027-01-02'), '30 décembre 2026 – 2 janvier 2027')
})

test("le nombre de jours d'absence compte les deux bornes", () => {
  assert.equal(absenceLength('2026-11-18', '2026-11-19'), 2)
  assert.equal(absenceLength('2026-11-18', '2026-11-18'), 1)
  assert.equal(absenceLength('2026-11-30', '2026-12-02'), 3)
})

// Les copies front des règles doivent donner les mêmes réponses que le back-end (absences.rules.ts),
// sinon un bouton serait proposé puis refusé par le serveur (ou caché à tort).
test('les boutons suivent les mêmes règles que le serveur (RG9, RG10, RG11)', () => {
  // RG9 : annuler seulement avant le début.
  assert.equal(canCancel(TODAY, TODAY), false)
  assert.equal(canCancel('2026-11-24', TODAY), true)
  // RG10 : fin modifiable si elle n'est ni aujourd'hui ni demain.
  assert.equal(canChangeEndDate('2026-11-24', TODAY), false)
  assert.equal(canChangeEndDate('2026-11-25', TODAY), true)
  // RG11 : justificatif pendant l'absence et jusqu'au 7e jour après la fin, jamais pour une injustifiée.
  const illness = { requiresDocument: true, startDate: '2026-11-10', endDate: '2026-11-16' }
  assert.equal(canRecordDocument(illness, '2026-11-09'), false)
  assert.equal(canRecordDocument(illness, '2026-11-23'), true)
  assert.equal(canRecordDocument(illness, '2026-11-24'), false)
  assert.equal(canRecordDocument({ ...illness, requiresDocument: false }, '2026-11-12'), false)
})
