import assert from 'node:assert/strict';
import test from 'node:test';
import {customTemplates, workflows} from '../src/core/id-templates.ts';
import {LanguageSession, validateNewId} from '../src/renderer/session.ts';

function generate(workflow, label, inputs) {
  return workflows[workflow].templates.find(template => template.label === label).generate(inputs);
}

test('submission templates use only the intended SID and preserve nested path segments', () => {
  const map = 'Maps/2021SeasonCollab/1-Spring/bonus-pack/A+B.bin';
  const base = '2021SeasonCollab_1_Spring_bonus_pack_A_B';
  assert.equal(generate(1, 'Map Author', {map}), base + '_author');
  assert.equal(generate(1, 'Collab Credits', {map}), base + '_collabcredits');
  assert.equal(generate(1, 'Credits Tags', {map}), base + '_collabcreditstags');
  assert.equal(generate(1, 'Side-specific Credits Tags', {map, side: 'C'}), base + '_c_collabcreditstags');
  assert.equal(generate(1, 'Start Checkpoint Name', {map, side: 'B'}), base + '_B_start');
  assert.equal(generate(0, 'Heart Poem', {map, side: 'A'}), 'poem_' + base + '_A');
});

test('organizer templates take explicit lobby and gym SIDs independently of Collab ID', () => {
  const collab = '2021SeasonCollab';
  assert.equal(generate(2, 'Lobby Set Name', {collab}), '2021SeasonCollab_0_Lobbies');
  assert.equal(generate(2, 'Endscreen Collab Name', {collab}), 'endscreen_collabname_2021SeasonCollab');
  assert.equal(generate(2, 'Lobby Journal Title', {lobby: collab + '/0-Lobbies/1-Spring'}),
    '2021SeasonCollab_0_Lobbies_1_Spring_journal');
  assert.equal(generate(2, 'Gym Name', {gym: collab + '/0-Gyms/2-Winter'}), '2021SeasonCollab_0_Gyms_2_Winter');
  assert.equal(generate(2, 'Gym Tech Category', {collab, tech: 'railed_super'}), '2021SeasonCollab_gym_railed_super_category');
});

test('custom presets accept manual values and reject missing or malformed fields', () => {
  assert.equal(customTemplates[0].generate({prefix: 'SC21', scope: 'mapper', local: 'hint1'}), 'SC21_mapper_hint1');
  assert.equal(customTemplates[1].generate({map: 'SC21/1-Spring/map', local: 'intro'}), 'SC21_1_Spring_map_intro');
  assert.equal(customTemplates[0].generate({prefix: 'SC21', local: 'hint1'}), '');
  assert.equal(customTemplates[1].generate({map: 'SC21/../map', local: 'intro'}), '');
});

test('digit-leading IDs survive insertion, serialization, and case-insensitive lookup', () => {
  const data = bytes => ({sourceId: 'English.txt', vanillaId: '', revision: 'fixture', bytes});
  const session = new LanguageSession(data(new TextEncoder().encode('FIRST=Sample\n')));
  const id = '2021SeasonCollab_1_Spring_map_author';
  validateNewId(id);
  session.add(id);
  assert.throws(() => session.add(id.toUpperCase()), /already exists/);
  const reopened = new LanguageSession(data(session.document.toBytes()));
  assert.equal(reopened.document.getEntry(id.toLowerCase()).id, id);
});
