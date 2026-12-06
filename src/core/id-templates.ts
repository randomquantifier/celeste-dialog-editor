import {isDialogueMetadata, newDialogueIdPattern} from './dialogue-syntax.ts';

export const inputLabels = {
  map: 'Map SID',
  levelSet: 'Level set path',
  lobby: 'Lobby SID',
  gym: 'Gym SID',
  collab: 'Collab ID',
  side: 'Map Side',
  room: 'Checkpoint room',
  tech: 'Gym Marker tech ID',
  prefix: 'Project prefix',
  scope: 'Scope',
  local: 'Local ID',
} as const;

export type TemplateField = keyof typeof inputLabels;
export type TemplateInputs = Partial<Record<TemplateField, string>>;

export function mapSID(path: string) {
  return path.trim().replace(/\\/g, '/').replace(/^Maps\//i, '').replace(/\.bin$/i, '');
}

function keyPart(value: string) {
  return value.replace(/[ /+\-]/g, '_');
}

function template<const Fields extends readonly TemplateField[]>(
  label: string, fields: Fields, format: (...values: {[Index in keyof Fields]: string}) => string,
  sideOverride = false,
) {
  return {
    label, fields, sideOverride,
    generate(inputs: TemplateInputs) {
      const values = fields.map(field => {
        const raw = inputs[field]?.trim() ?? '';
        const value = ['map', 'lobby', 'gym'].includes(field) ? mapSID(raw) : raw;
        if (field === 'side') return /^[abc]$/i.test(value) ? value.toUpperCase() : '';
        if (['map', 'levelSet', 'lobby', 'gym'].includes(field) &&
            value.split('/').some(segment => !segment || segment === '.' || segment === '..')) return '';
        return keyPart(value);
      });
      if (values.some(value => !newDialogueIdPattern.test(value))) return '';
      const id = format(...values as unknown as {[Index in keyof Fields]: string});
      return isDialogueMetadata(id) ? '' : id;
    },
  };
}

const mapName = (sid: string) => sid;
const standard = [
  template('Map / Chapter Name', ['map'], mapName),
  template('Campaign Name', ['levelSet'], name => name),
  template('Checkpoint Name', ['map', 'room'], (sid, room) => `${sid}_${room}`),
  template('Start Checkpoint Name', ['map', 'side'], (sid, side) => `${sid}_${side}_start`),
  template('Heart Poem', ['map', 'side'], (sid, side) => `poem_${sid}_${side}`),
  template('Intro Postcard', ['map'], sid => `${sid}_postcard`),
  template('B-Side Remix Name', ['map'], sid => `${sid}_remix`),
  template('B-Side Remix Artist', ['map'], sid => `${sid}_remix_artist`),
];

export const workflows = [
  {label: 'Standard Map', templates: standard},
  {label: 'Collab Submission / HeartSide', templates: [
    template('Map Author', ['map'], sid => `${sid}_author`),
    template('Collab Credits', ['map'], sid => `${sid}_collabcredits`),
    template('Credits Tags', ['map'], sid => `${sid}_collabcreditstags`),
    template('Side-specific Credits', ['map', 'side'], (sid, side) => `${sid}_${side.toLowerCase()}_collabcredits`, true),
    template('Side-specific Credits Tags', ['map', 'side'], (sid, side) => `${sid}_${side.toLowerCase()}_collabcreditstags`, true),
    ...standard,
  ]},
  {label: 'Collab Main Project', templates: [
    template('Lobby Set Name', ['collab'], collab => `${collab}_0_Lobbies`),
    template('Endscreen Collab Name', ['collab'], collab => `endscreen_collabname_${collab}`),
    template('Lobby Name', ['lobby'], mapName),
    template('Lobby Journal Title', ['lobby'], sid => `${sid}_journal`),
    template('Gym Name', ['gym'], mapName),
    template('Gym Tech Name', ['collab', 'tech'], (collab, tech) => `${collab}_gym_${tech}_name`),
    template('Gym Tech Category', ['collab', 'tech'], (collab, tech) => `${collab}_gym_${tech}_category`),
  ]},
];

export const customTemplates = [
  template('Project, Scope and Local ID', ['prefix', 'scope', 'local'], (prefix, scope, id) => `${prefix}_${scope}_${id}`),
  template('Map SID and Local ID', ['map', 'local'], (sid, id) => `${sid}_${id}`),
];
