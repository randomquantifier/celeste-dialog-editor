import {widgetProperties} from './widgets.ts';

const paths = {
  portrait: 'M2 3a1 1 0 0 1 1-1h10a1 1 0 0 1 1 1v10a1 1 0 0 1-1 1H3a1 1 0 0 1-1-1z M6.4 6.4a1.6 1.6 0 1 1 3.2 0 1.6 1.6 0 1 1-3.2 0 M4.9 12v-.5a3.1 2.1 0 0 1 6.2 0v.5',
  wait: 'M6 1.75h4 M8 6.75v2.5 M12.1 4.8l1-1 M13.5 9.25a5.5 5.5 0 1 1-11 0 5.5 5.5 0 0 1 11 0z',
  reference: 'M6.2 9.8l3.6-3.6 M5.3 6.4l-2.4 2.4a3 3 0 0 0 4.2 4.2l2.1-2.1 M6.8 5.1 8.9 3a3 3 0 0 1 4.2 4.2l-2.4 2.4',
  'line-break': 'M13.75 3.5v3.75a2.5 2.5 0 0 1-2.5 2.5H2.75 M5.75 6.75l-3 3 3 3',
  'page-break': 'M4.25 6.1V2h5.4l2.1 2.1v2z m5.4-4.1v2.1h2.1 M4.25 14V9.9h5.4l2.1 2.1v2z m5.4-4.1V12h2.1 M2 8h2 M7 8h2 M12 8h2',
  anchor: 'M3 2.5h10 M3 13.5h10 M8 5v6 M6 7l2-2 2 2 M6 9l2 2 2-2',
  space: 'M2.75 9.5v3h10.5v-3',
} as const;

type CommandIconName = keyof typeof paths;

export function iconForCommand(raw: string): CommandIconName | undefined {
  const {kind, value} = widgetProperties(raw);
  if (kind === 'boundary') {
    if (value === 'n') return 'line-break';
    if (value === 'break') return 'page-break';
    if (value === 'left' || value === 'right') return 'portrait';
  }
  if (kind === 'portrait' || kind === 'wait' || kind === 'reference' || kind === 'space' || kind === 'anchor') return kind;
}

const svgProps = {
  className: 'command-icon', width: 16, height: 16, viewBox: '0 0 16 16',
  fill: 'none', stroke: 'currentColor', strokeWidth: 1.75, strokeLinecap: 'round', strokeLinejoin: 'round',
  'aria-hidden': true, focusable: 'false',
} as const;

export function CommandIcon({name}: {name: CommandIconName}) {
  return <svg {...svgProps}><path d={paths[name]} /></svg>;
}

export function createCommandIcon(doc: Document, name: CommandIconName) {
  const namespace = 'http://www.w3.org/2000/svg';
  const svg = doc.createElementNS(namespace, 'svg');
  for (const [key, value] of Object.entries(svgProps)) {
    const attribute = key === 'className' ? 'class' : key.replace(/^stroke[A-Z]/, prefix => 'stroke-' + prefix.at(-1)!.toLowerCase());
    svg.setAttribute(attribute, String(value));
  }
  const path = doc.createElementNS(namespace, 'path');
  path.setAttribute('d', paths[name]);
  svg.append(path);
  return svg;
}
