import test from 'node:test';
import assert from 'node:assert/strict';
import {
  RULESETS,
  DEFAULT_RULESET_ID,
  getRuleset,
  getSetTargetPts,
  getSetScoreStatus,
  applySubAndLineups,
  computeUnifiedStats,
  sortRows
} from '../shared/stats-engine.js';

test('Rulesets default to Mamanet (21/21/15, 8s serve, Libero can serve) and support Catchball Association (25/25/15, 5s serve, no Libero serve)', () => {
  assert.equal(DEFAULT_RULESET_ID, 'mamanet');
  const def = getRuleset();
  assert.equal(def.id, 'mamanet');
  assert.equal(def.sets12TargetPts, 21);
  assert.equal(def.set3TargetPts, 15);
  assert.equal(def.serveClockSec, 8);
  assert.equal(def.liberoCanServe, true);
  assert.equal(def.maxSubsPerSet, 6);
  assert.equal(def.maxTimeoutsPerSet, 2);

  const assoc = getRuleset('catchball_association');
  assert.equal(assoc.id, 'catchball_association');
  assert.equal(assoc.sets12TargetPts, 25);
  assert.equal(assoc.set3TargetPts, 15);
  assert.equal(assoc.serveClockSec, 5);
  assert.equal(assoc.liberoCanServe, false);

  assert.equal(getSetTargetPts('mamanet', 1), 21);
  assert.equal(getSetTargetPts('mamanet', 3), 15);
  assert.equal(getSetTargetPts('catchball_association', 2), 25);

  // Set score status (win by 2)
  assert.equal(getSetScoreStatus(21, 19, 'mamanet', 1).winner, 'us');
  assert.equal(getSetScoreStatus(21, 20, 'mamanet', 1).winner, null);
  assert.equal(getSetScoreStatus(21, 20, 'mamanet', 1).ourSetPoint, true);
  assert.equal(getSetScoreStatus(21, 19, 'catchball_association', 1).winner, null);
  assert.equal(getSetScoreStatus(25, 23, 'catchball_association', 1).winner, 'us');
});

test('applySubAndLineups preserves Rotation # across mid-set Substitutions, updates Front/Back rows, rotates subbed player on side-out, and correlates No Coverage to subbed player', () => {
  const roster = [
    { number: '1', name: 'Ava' },
    { number: '2', name: 'Bea' },
    { number: '3', name: 'Cora' },
    { number: '4', name: 'Dana' },
    { number: '5', name: 'Ella' },
    { number: '6', name: 'Faye' },
    { number: '12', name: 'Sara' }
  ];
  const meta = {
    startingRotation: 1,
    startingServeSide: 'opp',
    setNumber: 1,
    startingLineup: { 1: '1', 2: '2', 3: '3', 4: '4', 5: '5', 6: '6' }
  };

  const events = [
    // R1 receiving: #4 Dana is in Z4 (Front Left)
    { set: 1, player: '4', statType: 'Attack', zone: 'Center', outcome: 'Fail' },
    // Mid-set substitution at Z4: #12 Sara IN for #4 Dana -> MUST STAY R1!
    { set: 1, player: '12', statType: 'Substitution', zone: 'Z4', outcome: 'In: #12 Sara / Out: #4 Dana' },
    // No Coverage drop in Front Z4 -> MUST correlate to #12 Sara (subbed player), still R1!
    { set: 1, player: 'Team', statType: 'No Coverage', zone: 'Front Z4 (15,20)', outcome: 'Point Lost', dropX: 15, dropY: 20 },
    // Side-out won by us -> still stamped R1, then rotates clockwise so #12 Sara moves Z4 -> Z3 in R2!
    { set: 1, player: '12', statType: 'Attack', zone: 'Line', outcome: 'Success' },
    // Now in R2: Front Row should be Z4=#5 Ella, Z3=#12 Sara, Z2=#3 Cora!
    { set: 1, player: '12', statType: 'Attack', zone: 'Center', outcome: 'Success' }
  ];

  const lined = applySubAndLineups(events, meta, roster);

  assert.equal(lined[0].rotation, 1);
  assert.match(lined[0].frontRow, /#4 Dana/);

  assert.equal(lined[1].statType, 'Substitution');
  assert.equal(lined[1].rotation, 1, 'Substitution must NEVER change Rotation #');
  assert.match(lined[1].frontRow, /#12 Sara/, 'Subbed-in player must appear in Front Row immediately');
  assert.doesNotMatch(lined[1].frontRow, /#4 Dana/);

  assert.equal(lined[2].rotation, 1, 'Rally after substitution must stay in R1');
  assert.equal(lined[2].responsiblePlayer, '12', 'No Coverage in Z4 must correlate to subbed-in #12 Sara');
  assert.equal(lined[2].player, '12');

  assert.equal(lined[3].rotation, 1, 'Side-out winning rally is still logged under R1 before rotating');
  assert.equal(lined[4].rotation, 2, 'Next rally after side-out rotates to R2');
  assert.equal(lined[4].frontRow, '#5 Ella, #12 Sara, #3 Cora', 'Substituted player #12 Sara must rotate clockwise into Z3');
});

test('computeUnifiedStats tracks multiple Front/Back lineup variants per Rotation #, sorts High -> Low by default, and sortRows supports sorting by ALL columns', () => {
  const events = [
    // R1 with original lineup: 1-0 (+1)
    { set: 1, rotation: 1, player: '4', playerName: 'Dana', statType: 'Attack', zone: 'Center', outcome: 'Success', frontRow: '#4 Dana, #3 Cora, #2 Bea', backRow: '#5 Ella, #6 Faye, #1 Ava' },
    // Sub in R1
    { set: 1, rotation: 1, player: '12', playerName: 'Sara', statType: 'Substitution', zone: 'Z4', outcome: 'In: #12 Sara / Out: #4 Dana', frontRow: '#12 Sara, #3 Cora, #2 Bea', backRow: '#5 Ella, #6 Faye, #1 Ava' },
    // R1 with subbed lineup: 0-2 (-2) -> R1 aggregate is 1-2 (-1)
    { set: 1, rotation: 1, player: 'Team', statType: 'Point Conceded', zone: '', outcome: 'Opp Point', frontRow: '#12 Sara, #3 Cora, #2 Bea', backRow: '#5 Ella, #6 Faye, #1 Ava' },
    { set: 1, rotation: 1, player: '12', playerName: 'Sara', statType: 'Unforced Error', zone: '', outcome: 'Error', frontRow: '#12 Sara, #3 Cora, #2 Bea', backRow: '#5 Ella, #6 Faye, #1 Ava' },
    // R3 dominant rotation: 3-0 (+3)
    { set: 1, rotation: 3, player: '3', playerName: 'Cora', statType: 'Attack', zone: 'Line', outcome: 'Success', frontRow: '#6 Faye, #5 Ella, #4 Dana', backRow: '#1 Ava, #2 Bea, #3 Cora' },
    { set: 1, rotation: 3, player: '3', playerName: 'Cora', statType: 'Serve', zone: '', outcome: 'Ace', frontRow: '#6 Faye, #5 Ella, #4 Dana', backRow: '#1 Ava, #2 Bea, #3 Cora' },
    { set: 1, rotation: 3, player: '5', playerName: 'Ella', statType: 'Block', zone: '', outcome: 'Kill', frontRow: '#6 Faye, #5 Ella, #4 Dana', backRow: '#1 Ava, #2 Bea, #3 Cora' },
    // R2 mid rotation: 1-0 (+1)
    { set: 1, rotation: 2, player: '5', playerName: 'Ella', statType: 'Attack', zone: 'Center', outcome: 'Success', frontRow: '#5 Ella, #4 Dana, #3 Cora', backRow: '#6 Faye, #1 Ava, #2 Bea' },
    // Timeout & Set End should not count as points
    { set: 1, rotation: 2, player: 'Team', statType: 'Timeout', zone: '~60s', outcome: 'Our Timeout' },
    { set: 1, rotation: 2, player: 'Team', statType: 'Set End', zone: 'Side Switch', outcome: 'Set Won' }
  ];

  const stats = computeUnifiedStats(events, { ruleset: 'mamanet' });

  assert.equal(stats.ruleset.id, 'mamanet');
  assert.equal(stats.summary.ourPts, 5);
  assert.equal(stats.summary.oppPts, 2);
  assert.equal(stats.summary.timeouts, 1);
  assert.equal(stats.summary.setEnds, 1);
  assert.equal(stats.summary.subs, 1);

  // Default High -> Low sort on rotations: R3 (+3) > R2 (+1) > ... > R1 (-1)
  assert.equal(stats.rotations[0].rotation, 3, 'Strongest rotation R3 (+3) must sort first High -> Low');
  assert.equal(stats.rotations[0].netDiff, 3);
  assert.equal(stats.rotations[1].rotation, 2, 'Second strongest R2 (+1) must sort second');
  const r1 = stats.rotations.find((r) => r.rotation === 1);
  assert.equal(r1.netDiff, -1);
  assert.equal(r1.subsCount, 1);
  assert.equal(r1.variants.length, 2, 'R1 must retain BOTH original and subbed Front/Back lineup variants');
  assert.equal(r1.variants[0].netDiff, 1, 'R1 variants must be sorted High -> Low');
  assert.equal(r1.variants[1].netDiff, -2);

  // Sort by ALL columns via sortRows
  const byRotAsc = sortRows(stats.rotations, 'rotation', 'asc');
  assert.deepEqual(byRotAsc.map((r) => r.rotation), [1, 2, 3, 4, 5, 6]);
  const byOppDesc = sortRows(stats.rotations, 'oppPts', 'desc');
  assert.equal(byOppDesc[0].rotation, 1, 'Sorting by oppPts desc puts R1 (2 opp pts) first');
  const byFrontAlpha = sortRows(stats.rotations.filter((r) => r.frontRow), 'frontRow', 'asc');
  assert.equal(byFrontAlpha.length, 3);

  // Chemistry sorted High -> Low
  assert.ok(stats.chemistry.frontFull.length >= 3);
  assert.ok(stats.chemistry.frontFull[0].netDiff >= stats.chemistry.frontFull[1].netDiff);
  assert.ok(stats.chemistry.backFull[0].netDiff >= stats.chemistry.backFull[1].netDiff);

  // Players sorted High -> Low
  assert.equal(stats.players[0].number, '3');
  assert.equal(stats.players[0].netImpact, 2);
});

test('applySubAndLineups remembers replaced player for Libero and automatically rotates original player back on Front Row entry', () => {
  const roster = [
    { number: '1', name: 'Ava' },
    { number: '2', name: 'Bea' },
    { number: '3', name: 'Cora' },
    { number: '4', name: 'Dana' },
    { number: '5', name: 'Ella' },
    { number: '6', name: 'Faye' },
    { number: '8', name: 'Liv' } // Libero
  ];
  const meta = {
    ruleset: 'mamanet',
    liberoNumber: '8',
    startingRotation: 1,
    startingServeSide: 'opp',
    setNumber: 1,
    startingLineup: { 1: '1', 2: '2', 3: '3', 4: '4', 5: '5', 6: '6' }
  };

  const events = [
    // Libero #8 Liv enters Back Left (Z5) replacing #5 Ella in R1 (stays R1!)
    { set: 1, player: '8', statType: 'Substitution', zone: 'Z5', outcome: 'Libero In: #8 Liv / Out: #5 Ella' },
    // Side-out win in R1 -> rotates clockwise so Z5 moves to Z4 (Front Left)! #8 Liv must auto-swap out and #5 Ella must rotate back into Z4!
    { set: 1, player: '4', statType: 'Attack', zone: 'Center', outcome: 'Success' },
    // Now in R2: Front Row MUST have #5 Ella in Z4 (NOT #8 Liv!), and No Coverage in Front Z4 must correlate to #5 Ella!
    { set: 1, player: 'Team', statType: 'No Coverage', zone: 'Front Z4 (18,22)', outcome: 'Point Lost', dropX: 18, dropY: 22 }
  ];

  const lined = applySubAndLineups(events, meta, roster);
  assert.equal(lined[0].rotation, 1);
  assert.equal(lined[0].backRow, '#8 Liv, #6 Faye, #1 Ava', 'Libero #8 Liv replaces #5 Ella in Back Left Z5');
  assert.equal(lined[1].rotation, 1);
  assert.equal(lined[2].rotation, 2);
  assert.equal(lined[2].frontRow, '#5 Ella, #4 Dana, #3 Cora', 'Original player #5 Ella must automatically rotate back into Front Left Z4');
  assert.doesNotMatch(lined[2].frontRow, /#8 Liv/, 'Libero must NEVER appear in Front Row');
  assert.equal(lined[2].responsiblePlayer, '5', 'Front Z4 No Coverage must correlate to restored #5 Ella');

  // Under Catchball Association (liberoCanServe: false), Libero cannot enter Z1
  const assocEvents = [
    { set: 1, player: '8', statType: 'Substitution', zone: 'Z1', outcome: 'Libero In: #8 Liv / Out: #1 Ava' }
  ];
  const assocLined = applySubAndLineups(assocEvents, { ...meta, ruleset: 'catchball_association' }, roster);
  assert.equal(assocLined[0].backRow, '#5 Ella, #6 Faye, #1 Ava', 'Catchball Association must not place Libero in Z1 server slot');
});

