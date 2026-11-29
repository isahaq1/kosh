/**
 * @packageDocumentation
 * `@custom/visitor`: **Visitor management**, a custom module kept in `custom_modules/` — the worked example of
 * docs/custom-modules.md. Gate passes registered at reception, approved by the host, checked in and out at the
 * gate; who is inside now; blocked visitors kept out.
 *
 * The manifest says everything the framework builds from: the app and its menus, the access levels (installing
 * the module gives nobody access), the events other modules may listen to, the printed gate pass, the import
 * templates, the overview, and the views and searches of each model.
 */
import { messaging } from '@kosh/messaging';
import { defineModule } from '@kosh/modules-sdk';
import { reporting } from '@kosh/reporting';
import { action, form, kanban, list, search } from '@kosh/views';
import { visitorDemo } from './demo.js';
import { Visit, Visitor, visitorShutro } from './module.js';

export { OPEN_STATES, Visit, Visitor, visitorShutro } from './module.js';

export const visitor: ReturnType<typeof defineModule> = defineModule({
  shutro: visitorShutro,
  kosh: '^0.1.0',
  hooks: { demo: visitorDemo },
  depends: [messaging, reporting],
  app: {
    code: 'visitors',
    label: 'Visitors',
    icon: 'visitors',
    sequence: 40,
    category: 'Custom',
    summary: 'Gate passes approved by the host, checked in and out at the gate, who is inside now',
  },
  // Bangla for every label it serves (`pnpm i18n:extract`, then fill the empty entries).
  i18n: { bn: () => import('./i18n/bn.js') },
  accessLevels: {
    host: { label: 'Host (sees and decides their own visitors)', groups: ['visitor.host'] },
    guard: {
      label: 'Reception and gate (registers, checks in and out)',
      groups: ['visitor.guard'],
      implies: ['host'],
    },
    manager: {
      label: 'Visitors manager (decides any visit, blocks visitors)',
      groups: ['visitor.manager'],
      implies: ['guard'],
    },
  },
  events: [
    { topic: 'visitor.visit.requested', model: 'visitor.visit', label: 'Visit sent to the host' },
    { topic: 'visitor.visit.approved', model: 'visitor.visit', label: 'Visit approved' },
    { topic: 'visitor.visit.refused', model: 'visitor.visit', label: 'Visit refused' },
    { topic: 'visitor.visit.arrived', model: 'visitor.visit', label: 'Visitor checked in' },
    { topic: 'visitor.visit.departed', model: 'visitor.visit', label: 'Visitor checked out' },
  ],
  documents: [
    {
      key: 'gate_pass',
      name: 'Gate pass',
      model: 'visitor.visit',
      layout: {
        paper: 'A4',
        header: '{{company.name}}',
        blocks: [
          { kind: 'heading', id: 'title', text: 'Gate pass {{name}}', level: 1 },
          {
            kind: 'fields',
            id: 'who',
            items: [
              { label: 'Visitor', bind: 'visitor.name' },
              { label: 'Company', bind: 'visitor.organization' },
              { label: 'Host', bind: 'host.name' },
              { label: 'Purpose', bind: 'purpose' },
              { label: 'Day of the visit', bind: 'visitDate' },
              { label: 'Badge number', bind: 'badge' },
              { label: 'Vehicle number', bind: 'vehicle' },
              { label: 'Carrying', bind: 'carrying' },
            ],
          },
          { kind: 'qr', id: 'qr', bind: 'name', size: 35, label: 'Show this at the gate' },
          { kind: 'signature', id: 'sign', labels: ['Host', 'Gate'] },
        ],
      },
    },
  ],
  importTemplates: [
    {
      key: 'visitors',
      model: 'visitor.visitor',
      label: 'Visitors',
      columns: [
        { header: 'Name', field: 'name' },
        { header: 'Mobile', field: 'phone' },
        { header: 'Email', field: 'email' },
        { header: 'Company', field: 'organization' },
        { header: 'Identity document', field: 'idType' },
        { header: 'Document number', field: 'idNumber' },
      ],
    },
    {
      key: 'visits',
      model: 'visitor.visit',
      label: 'Visits',
      columns: [
        { header: 'Visitor', field: 'visitor' },
        { header: 'Host', field: 'host' },
        { header: 'Purpose', field: 'purpose' },
        { header: 'About', field: 'purposeNote' },
        { header: 'Day of the visit', field: 'visitDate' },
        { header: 'Vehicle number', field: 'vehicle' },
      ],
    },
  ],
  overview: {
    cards: [
      {
        id: 'inside',
        title: 'Inside now',
        kind: 'kpi',
        model: 'visitor.visit',
        measure: 'count',
        filter: { state: 'inside' },
        w: 3,
      },
      {
        id: 'waiting_host',
        title: 'Waiting for the host',
        kind: 'kpi',
        model: 'visitor.visit',
        measure: 'count',
        filter: { state: 'requested' },
        w: 3,
      },
      {
        id: 'expected',
        title: 'Approved, not arrived',
        kind: 'kpi',
        model: 'visitor.visit',
        measure: 'count',
        filter: { state: 'approved' },
        w: 3,
      },
      {
        id: 'visits_month',
        title: 'Visits this month',
        kind: 'kpi',
        model: 'visitor.visit',
        measure: 'count',
        filter: { state: 'left' },
        comparison: { field: 'visitDate', mode: 'previous' },
        w: 3,
      },
      {
        id: 'by_purpose',
        title: 'Visits by purpose',
        kind: 'chart',
        model: 'visitor.visit',
        measure: 'count',
        groupBy: 'purpose',
        chart: 'pie',
        w: 6,
      },
      {
        id: 'by_day',
        title: 'Visits by day',
        kind: 'chart',
        model: 'visitor.visit',
        measure: 'count',
        groupBy: 'visitDate:day',
        chart: 'bar',
        w: 6,
      },
      {
        id: 'by_host',
        title: 'Visits by host',
        kind: 'pivot',
        model: 'visitor.visit',
        measure: 'count',
        groupBy: 'host',
        w: 6,
      },
      {
        id: 'time_inside',
        title: 'Minutes inside by purpose',
        kind: 'pivot',
        model: 'visitor.visit',
        measure: 'sum:minutesInside',
        groupBy: 'purpose',
        filter: { state: 'left' },
        w: 6,
      },
    ],
  },
  actions: {
    'visitor.action_visits': action(Visit, {
      label: 'Visits',
      views: ['kanban', 'list', 'form'],
    }),
    'visitor.action_visitors': action(Visitor, {
      label: 'Visitors',
      views: ['list', 'form'],
    }),
  },
  menus: [
    { id: 'visitor.root', label: 'Visitors', app: 'visitors' },
    {
      id: 'visitor.visits',
      parent: 'visitor.root',
      label: 'Visits',
      action: 'visitor.action_visits',
      sequence: 1,
    },
    {
      id: 'visitor.visitors',
      parent: 'visitor.root',
      label: 'Visitors',
      action: 'visitor.action_visitors',
      sequence: 2,
      visibleTo: ['visitor.guard'],
    },
  ],
  views: {
    'visitor.visit.kanban': kanban(Visit, {
      groupBy: 'state',
      card: {
        title: 'visitor',
        subtitle: 'host',
        footer: ['name', 'visitDate', 'purpose', 'badge'],
      },
    }),
    'visitor.visit.list': list(Visit, {
      columns: [
        'name',
        'visitDate',
        'visitor',
        'host',
        'purpose',
        'badge',
        'checkedInAt',
        'checkedOutAt',
        { field: 'state', widget: 'badge' },
      ],
      decorations: {
        info: { state: 'requested' },
        success: { state: 'inside' },
        neutral: { state: { in: ['left', 'refused', 'cancel'] } },
      },
    }),
    'visitor.visit.form': form(Visit, (k) => ({
      header: {
        statusbar: 'state',
        buttons: [
          k.button('request', { primary: true, label: 'Send to the host' }),
          k.button('approve', { primary: true, label: 'Approve' }),
          k.button('refuse', { label: 'Refuse' }),
          k.button('arrive', { primary: true, label: 'Check in' }),
          k.button('depart', { primary: true, label: 'Check out' }),
          k.button('cancel', { label: 'Cancel' }),
        ],
      },
      readonlyWhen: { state: { in: ['left', 'refused', 'cancel'] } },
      sheet: [
        k.stats('related', [
          {
            id: 'visitor_visits',
            label: 'This visitor’s visits',
            model: Visit,
            where: { visitor: { $record: 'visitor' } },
            action: 'visitor.action_visits',
          },
        ]),
        k.group('main', ['name', 'visitor', 'host', 'visitDate', 'purpose', 'purposeNote'], {
          description:
            'Reception registers the visit and sends it to the host, who approves or refuses it.',
        }),
        k.group('gate', ['badge', 'vehicle', 'carrying'], {
          label: 'At the gate',
          description: 'The gate checks the visitor in on the day of the visit, with a badge.',
        }),
        k.group('decision', ['refuseReason'], { label: 'Refused' }),
        k.group('times', ['checkedInAt', 'checkedOutAt', 'minutesInside'], { label: 'When' }),
      ],
      chatter: true,
    })),
    'visitor.visitor.list': list(Visitor, {
      columns: ['name', 'organization', 'phone', 'idType', 'idNumber', 'blocked'],
      decorations: { danger: { blocked: true } },
    }),
    'visitor.visitor.form': form(Visitor, (k) => ({
      header: { buttons: [] },
      sheet: [
        k.stats('related', [
          {
            id: 'visits',
            label: 'Visits',
            model: Visit,
            where: { visitor: { $record: 'id' } },
            action: 'visitor.action_visits',
          },
        ]),
        k.group('main', ['name', 'organization', 'phone', 'email']),
        k.group('identity', ['idType', 'idNumber'], {
          label: 'Identity',
          description: 'The document shown at the gate.',
        }),
        k.group('block', ['blocked', 'blockedReason', 'note'], {
          label: 'Kept out',
          description: 'Only a Visitors manager blocks a visitor, saying why.',
        }),
      ],
    })),
  },
  search: {
    'visitor.visit': search(Visit, {
      fields: ['name', 'visitor.name', 'visitor.organization', 'badge'],
      filters: {
        inside: { label: 'Inside now', domain: { state: 'inside' }, group: 'state' },
        waiting: { label: 'Waiting for the host', domain: { state: 'requested' }, group: 'state' },
        mine: { label: 'My visitors', domain: { host: { $env: 'uid' } }, group: 'who' },
      },
      groupBy: ['state', 'host', 'purpose', 'visitDate:day'],
    }),
    'visitor.visitor': search(Visitor, {
      fields: ['name', 'organization', 'phone', 'idNumber'],
      filters: {
        blocked: { label: 'Blocked', domain: { blocked: true }, group: 'blocked' },
      },
      groupBy: ['organization', 'idType'],
    }),
  },
});
