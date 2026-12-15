import type { ClueConfig, TeamConfig } from './round1.types';

export const SAMPLE_TEAMS: TeamConfig[] = [
  { id: 'T01', name: 'Phoenix', code: 'PHX-901' },
  { id: 'T02', name: 'Nexus', code: 'NXS-902' },
  { id: 'T03', name: 'Apex', code: 'APX-903' },
  { id: 'T04', name: 'Atlas', code: 'ATL-904' },
  { id: 'T05', name: 'Meridian', code: 'MRD-905' },
  { id: 'T06', name: 'Vanguard', code: 'VGD-906' },
  { id: 'T07', name: 'Orion', code: 'ORN-907' },
  { id: 'T08', name: 'Catalyst', code: 'CTL-908' },
  { id: 'T09', name: 'Harbor', code: 'HBR-909' },
  { id: 'T10', name: 'Summit', code: 'SMT-910' },
  { id: 'T11', name: 'Vector', code: 'VCT-911' },
  { id: 'T12', name: 'Quarry', code: 'QRY-912' },
  { id: 'T13', name: 'Beacon', code: 'BCN-913' },
  { id: 'T14', name: 'Crest', code: 'CST-914' },
  { id: 'T15', name: 'Pioneer', code: 'PNR-915' },
];

export const SAMPLE_CLUES: ClueConfig[] = [
  {
    index: 0,
    id: 'clue-1',
    title: 'The Vault Ledger',
    prompt:
      'Review the attached vault dispatch note and identify the emergency codename referenced in the closing line.',
    acceptedAnswers: ['meridian-7', 'meridian 7'],
    resources: [
      {
        id: 'ledger-excerpt',
        filename: 'ledger-excerpt.txt',
        mimeType: 'text/plain; charset=utf-8',
        text: [
          'CRISIS ROOM // ROUND 01',
          'DISPATCH: VAULT-01',
          '--------------------------------------',
          'All physical seals verified at 08:42 IST.',
          'Secondary archive locked under protocol: MERIDIAN-7',
        ].join('\n'),
      },
    ],
  },
  {
    index: 1,
    id: 'clue-2',
    title: 'Telemetry Anomaly',
    prompt:
      'Inspect the JSON sensor dump and report the fault code emitted by the auxiliary relay.',
    acceptedAnswers: ['404-delta', '404 delta'],
    resources: [
      {
        id: 'sensor-dump',
        filename: 'sensor-dump.json',
        mimeType: 'application/json; charset=utf-8',
        text: JSON.stringify(
          {
            station: 'DECODE-ROOM-R1',
            relays: [
              { id: 'primary', status: 'nominal', code: '200-OK' },
              { id: 'auxiliary', status: 'fault', code: '404-DELTA' },
            ],
          },
          null,
          2
        ),
      },
    ],
  },
  {
    index: 2,
    id: 'clue-3',
    title: 'Facility Blueprint',
    prompt:
      'Examine the schematic SVG and enter the labeled wing containing the isolated terminal.',
    acceptedAnswers: ['north wing', 'north-wing'],
    resources: [
      {
        id: 'sector-map',
        filename: 'sector-map.svg',
        mimeType: 'image/svg+xml; charset=utf-8',
        text: '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 320 120"><rect width="320" height="120" fill="#f5f0e7"/><rect x="16" y="16" width="288" height="88" fill="none" stroke="#221f1c" stroke-width="2"/><text x="32" y="54" font-family="serif" font-size="18" fill="#221f1c">ISOLATED TERMINAL: NORTH WING</text><text x="32" y="82" font-family="sans-serif" font-size="12" fill="#7e2b3f">SECTOR R1-C3</text></svg>',
      },
    ],
  },
  {
    index: 3,
    id: 'clue-4',
    title: 'Intercepted Manifest',
    prompt:
      'Check the cargo manifest CSV and submit the restricted material flagged on priority tier 1.',
    acceptedAnswers: ['cobalt'],
    resources: [
      {
        id: 'cargo-manifest',
        filename: 'cargo-manifest.csv',
        mimeType: 'text/csv; charset=utf-8',
        text: [
          'Lot,Material,Tier,Cleared',
          'L-101,Graphite,2,yes',
          'L-102,Cobalt,1,no',
          'L-103,Copper,3,yes',
        ].join('\n'),
      },
    ],
  },
  {
    index: 4,
    id: 'clue-5',
    title: 'Final Override Key',
    prompt:
      'Verify the override briefing and accompanying acoustic signal, then enter the final activation phrase.',
    acceptedAnswers: ['ivory-protocol', 'ivory protocol'],
    resources: [
      {
        id: 'override-protocol',
        filename: 'override-protocol.txt',
        mimeType: 'text/plain; charset=utf-8',
        text: 'FINAL OVERRIDE PHRASE: IVORY-PROTOCOL\nCONFIRMATION CHANNEL: signal.wav',
      },
      {
        id: 'signal-wav',
        filename: 'signal.wav',
        mimeType: 'audio/wav',
        base64: 'UklGRigAAABXQVZFZm10IBAAAAABAAEARKwAAESsAAABAAgAZGF0YQQAAAAAAAAA',
      },
    ],
  },
];
