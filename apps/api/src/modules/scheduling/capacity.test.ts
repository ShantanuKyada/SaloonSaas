import { describe, expect, it } from 'vitest';
import { firstFullMoment, firstPlaceProblem, type PlaceLimit } from './capacity.js';

const M = 60_000;
const iv = (from: number, to: number) => ({ start: from * M, end: to * M });

describe('firstFullMoment', () => {
  it('is null while a place stays free', () => {
    expect(firstFullMoment([iv(0, 60)], iv(0, 60), 2)).toBeNull();
    expect(firstFullMoment([iv(0, 60), iv(60, 120)], iv(30, 90), 2)).toBeNull();
  });
  it('finds the first moment every place is taken, including ones that start part-way through', () => {
    expect(firstFullMoment([iv(0, 60), iv(0, 60)], iv(30, 90), 2)).toBe(30 * M);
    expect(firstFullMoment([iv(0, 40), iv(50, 70)], iv(30, 90), 1)).toBe(30 * M);
    expect(firstFullMoment([iv(50, 70)], iv(30, 90), 1)).toBe(50 * M);
  });
  it('a booking ending exactly when another starts does not overlap', () => {
    expect(firstFullMoment([iv(0, 30)], iv(30, 60), 1)).toBeNull();
    expect(firstFullMoment([iv(60, 90)], iv(30, 60), 1)).toBeNull();
  });
  it('no places at all is always full', () => {
    expect(firstFullMoment([], iv(10, 20), 0)).toBe(10 * M);
  });
});

describe('firstPlaceProblem', () => {
  const limits = new Map<string, PlaceLimit>([['chair', { typeId: 'chair', name: 'Hair chair', quantity: 2, used: [iv(0, 60)] }]]);
  it('counts the booking’s own services against each other', () => {
    const one = firstPlaceProblem(limits, [{ typeId: 'chair', start: 0, end: 30 * M }]);
    expect(one).toBeNull();
    const two = firstPlaceProblem(limits, [{ typeId: 'chair', start: 0, end: 30 * M }, { typeId: 'chair', start: 10 * M, end: 40 * M }]);
    expect(two).toMatchObject({ index: 0, at: 10 * M });
  });
  it('skips services with no limited place, and those the caller does not check', () => {
    expect(firstPlaceProblem(limits, [{ typeId: null, start: 0, end: M }, { typeId: 'bed', start: 0, end: M }])).toBeNull();
    const both = [{ typeId: 'chair', start: 0, end: 30 * M }, { typeId: 'chair', start: 0, end: 30 * M }];
    expect(firstPlaceProblem(limits, both, (i) => i === 1)).toMatchObject({ index: 1 });
    expect(firstPlaceProblem(limits, both, () => false)).toBeNull();
  });
});
