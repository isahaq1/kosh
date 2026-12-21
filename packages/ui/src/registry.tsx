/**
 * The renderer registry (RFC 0004 §5 escape hatches, RFC 0007 §5): view renderers by type, field widgets by name
 * (or field kind), node components by name, and pages (what client actions open, RFC 0008) by name. Modules add entries; replacing an existing one must be asked for
 * (`{ replace: true }`), so two modules cannot silently fight over a widget.
 */
import type { ComponentNode, Condition, FieldNode, ViewType } from '@kosh/views';
import type { ComponentType } from 'react';
import type { KoshApi, Row, ServedView, ViewField } from './api.js';

/** Props of a field widget (display and edit). */
export interface WidgetProps {
  readonly id: string;
  readonly node: FieldNode;
  readonly field: ViewField;
  readonly value: unknown;
  readonly record: Readonly<Record<string, unknown>>;
  readonly readonly: boolean;
  /** Absent in display-only contexts (list cells, cards). */
  readonly onChange?: (value: unknown) => void;
  readonly invalid?: boolean;
  /** The record's model, on forms (an image widget attaches its file to the record). */
  readonly model?: string;
}

/** Props of a registered node component (`{ kind: 'component', component: 'approvals.Panel' }`). */
export interface NodeComponentProps {
  readonly node: ComponentNode;
  readonly record: Row | null;
  readonly model: string;
  readonly served: ServedView;
  readonly api: KoshApi;
  /** The record's version (its ETag): changes after every save or transition, so components refetch with it. */
  readonly version: string | null;
  /** Reloads the record (after the component changed it on the server). */
  readonly reload: () => void;
}

/** Props of a view renderer. */
export interface ViewProps {
  readonly served: ServedView;
  /** The compiled search (`@kosh/search`). */
  readonly where: Condition | undefined;
  readonly groupBy: readonly string[];
  readonly order: readonly string[];
  readonly onOrder?: (order: readonly string[]) => void;
  /** Opens a record (`'new'` for a new one) in the form. */
  readonly onOpen: (id: number | 'new', defaults?: Record<string, unknown>) => void;
  /** The action has a form to open a record in (default: true); without one a list's rows do not open. */
  readonly openable?: boolean;
  /** Drill-down (report views): shows the records of `domain` in the list. */
  readonly onDrill?: (domain: Condition, label?: string) => void;
}

/** Props of the form renderer. */
export interface FormProps {
  readonly served: ServedView;
  readonly recordId: number | 'new';
  readonly defaults?: Record<string, unknown>;
  readonly onSaved: (id: number) => void;
  readonly onBack: () => void;
  /** Where the record sits: app › list (each with a way back), shown before the title (RFC 0010 §3.4). */
  readonly crumbs?: readonly { readonly label: string; readonly onClick?: () => void }[];
  /** Fields whose values are proposals (from a document): marked until the record is saved. */
  readonly proposed?: readonly string[];
  /** A new record opened already filled (a button of another record): it can be saved as it is. */
  readonly prefilled?: boolean;
  /** Its position in the list it was opened from, and the way to its neighbours. */
  readonly pager?: {
    readonly position: number;
    readonly total: number;
    readonly onPrev?: () => void;
    readonly onNext?: () => void;
  };
}

/** Props of a header item: what a module adds to the shell's header (`registry.registerHeaderItem`). */
export interface HeaderItemProps {
  readonly api: KoshApi;
}

/** Props of a search assistant: a control next to the search box that proposes a domain (`assistant.Ask`). */
export interface SearchAssistProps {
  readonly api: KoshApi;
  readonly model: string;
  /** Sets the search's custom domain, with what it means. */
  readonly onDomain: (where: Condition, label: string) => void;
}

/** Props of a chatter assistant: controls in a record's chatter (the AI assistant's summary and draft reply). */
export interface ChatterAssistProps {
  readonly api: KoshApi;
  readonly model: string;
  readonly id: number;
  /** Opens the message composer with this text, for the user to edit and send. */
  readonly onDraft: (text: string) => void;
}

/** Props of a create assistant: a control next to "New" that proposes a new record's values. */
export interface CreateAssistProps {
  readonly api: KoshApi;
  readonly model: string;
  /** Opens a new record with these values, `proposed` marked as proposals. */
  readonly onCreate: (
    values: Readonly<Record<string, unknown>>,
    proposed: readonly string[],
  ) => void;
}

/**
 * Props of a phone action: a control beside every phone number shown (Phone's click-to-call). `model` and `id` are
 * the record the number is shown on, when there is one.
 */
export interface PhoneActionProps {
  readonly api: KoshApi;
  readonly number: string;
  readonly model?: string;
  readonly id?: number;
  /** The field's label, for the control's accessible name. */
  readonly label: string;
}

/** Props of a selection action: a control in a list's bar of selected rows (Send by email). */
export interface SelectionActionProps {
  readonly api: KoshApi;
  readonly model: string;
  readonly ids: readonly number[];
  /** Clears the selection, refreshes the list and says `message`. */
  readonly done: (message: string, tone?: 'info' | 'danger') => void;
}

/** Props of a page: what a client action opens (`{ type: 'client', page: 'settings.Apps' }`). */
export interface PageProps {
  readonly api: KoshApi;
  /** The action's label. */
  readonly label?: string;
  /** The app and action the page was opened from (a client action's page; absent for user pages). */
  readonly app?: string;
  readonly action?: string;
}

export class RegistryError extends Error {
  constructor(problem: string) {
    super(problem);
    this.name = 'RegistryError';
  }
}

type Kind =
  | 'view'
  | 'widget'
  | 'component'
  | 'page'
  | 'header'
  | 'userPage'
  | 'searchAssist'
  | 'chatterAssist'
  | 'createAssist'
  | 'selectionAction'
  | 'phoneAction';

/** Renderers, widgets and components by name. */
export class Registry {
  readonly #entries: Record<Kind, Map<string, ComponentType<never>>> = {
    view: new Map(),
    widget: new Map(),
    component: new Map(),
    page: new Map(),
    header: new Map(),
    userPage: new Map(),
    searchAssist: new Map(),
    chatterAssist: new Map(),
    createAssist: new Map(),
    selectionAction: new Map(),
    phoneAction: new Map(),
  };

  #add(kind: Kind, name: string, component: ComponentType<never>, replace: boolean): this {
    if (this.#entries[kind].has(name) && !replace)
      throw new RegistryError(
        `The ${kind} '${name}' is already registered. Pass { replace: true } to replace it.`,
      );
    this.#entries[kind].set(name, component);
    return this;
  }

  /** A view renderer for a view type (`list`, `form`, `kanban`) or a named custom view. */
  registerView(
    type: ViewType | string,
    component: ComponentType<ViewProps> | ComponentType<FormProps>,
    options: { readonly replace?: boolean } = {},
  ): this {
    return this.#add('view', type, component as ComponentType<never>, options.replace === true);
  }

  /** A field widget, by name (`badge`) or field kind (`many2one`). */
  registerWidget(
    name: string,
    component: ComponentType<WidgetProps>,
    options: { readonly replace?: boolean } = {},
  ): this {
    return this.#add('widget', name, component as ComponentType<never>, options.replace === true);
  }

  /** A node component (`approvals.Panel`). */
  registerComponent(
    name: string,
    component: ComponentType<NodeComponentProps>,
    options: { readonly replace?: boolean } = {},
  ): this {
    return this.#add(
      'component',
      name,
      component as ComponentType<never>,
      options.replace === true,
    );
  }

  /** A page client actions open (`settings.Apps`). */
  registerPage(
    name: string,
    component: ComponentType<PageProps>,
    options: { readonly replace?: boolean } = {},
  ): this {
    return this.#add('page', name, component as ComponentType<never>, options.replace === true);
  }

  view(name: string): ComponentType<ViewProps> | undefined {
    return this.#entries.view.get(name) as ComponentType<ViewProps> | undefined;
  }

  form(name = 'form'): ComponentType<FormProps> | undefined {
    return this.#entries.view.get(name) as ComponentType<FormProps> | undefined;
  }

  /** The widget for a node: its `widget`, else the field kind, else plain text. */
  widget(node: FieldNode, field: ViewField): ComponentType<WidgetProps> {
    const entries = this.#entries.widget;
    return (entries.get(node.widget ?? '') ??
      entries.get(field.kind) ??
      entries.get('char')) as ComponentType<WidgetProps>;
  }

  component(name: string): ComponentType<NodeComponentProps> | undefined {
    return this.#entries.component.get(name) as ComponentType<NodeComponentProps> | undefined;
  }

  readonly #homeItems = new Set<string>();

  /**
   * An item of the shell's header, before the language and theme menus (`notify.Bell`). With `home`, it is also in
   * the home page's corner, next to the account menu (notifications, messages).
   */
  registerHeaderItem(
    name: string,
    component: ComponentType<HeaderItemProps>,
    options: { readonly replace?: boolean; readonly home?: boolean } = {},
  ): this {
    if (options.home === true) this.#homeItems.add(name);
    else this.#homeItems.delete(name);
    return this.#add('header', name, component as ComponentType<never>, options.replace === true);
  }

  readonly #userPageLabels = new Map<string, string>();

  /**
   * A personal page every signed-in user reaches from the user menu, outside any app (`settings.ApiKeys`):
   * served at `/me/<name>`; `label` is an i18n key (`settings:apiKeys.title`). The server still decides what the
   * page may show and do.
   */
  registerUserPage(
    name: string,
    component: ComponentType<PageProps>,
    options: { readonly label: string; readonly replace?: boolean },
  ): this {
    this.#add('userPage', name, component as ComponentType<never>, options.replace === true);
    this.#userPageLabels.set(name, options.label);
    return this;
  }

  /** The user pages, in registration order, with their label keys. */
  userPages(): readonly {
    readonly name: string;
    readonly label: string;
    readonly component: ComponentType<PageProps>;
  }[] {
    return [...this.#entries.userPage].map(([name, component]) => ({
      name,
      label: this.#userPageLabels.get(name) ?? name,
      component: component as ComponentType<PageProps>,
    }));
  }

  /** The header items, in registration order. */
  headerItems(): readonly {
    readonly name: string;
    readonly component: ComponentType<HeaderItemProps>;
    /** Also on the home page. */
    readonly home: boolean;
  }[] {
    return [...this.#entries.header].map(([name, component]) => ({
      name,
      component: component as ComponentType<HeaderItemProps>,
      home: this.#homeItems.has(name),
    }));
  }

  /** A control next to every search box (the AI assistant's "Ask"). */
  registerSearchAssist(
    name: string,
    component: ComponentType<SearchAssistProps>,
    options: { readonly replace?: boolean } = {},
  ): this {
    return this.#add(
      'searchAssist',
      name,
      component as ComponentType<never>,
      options.replace === true,
    );
  }

  /** The search assistants, in registration order. */
  searchAssists(): readonly ComponentType<SearchAssistProps>[] {
    return [...this.#entries.searchAssist.values()] as ComponentType<SearchAssistProps>[];
  }

  /** Controls in every record's chatter (the AI assistant's "Summarize" and "Draft reply"). */
  registerChatterAssist(
    name: string,
    component: ComponentType<ChatterAssistProps>,
    options: { readonly replace?: boolean } = {},
  ): this {
    return this.#add(
      'chatterAssist',
      name,
      component as ComponentType<never>,
      options.replace === true,
    );
  }

  /** The chatter assistants, in registration order. */
  chatterAssists(): readonly ComponentType<ChatterAssistProps>[] {
    return [...this.#entries.chatterAssist.values()] as ComponentType<ChatterAssistProps>[];
  }

  /** Controls next to every list's "New" (the AI assistant's "Fill from a document"). */
  registerCreateAssist(
    name: string,
    component: ComponentType<CreateAssistProps>,
    options: { readonly replace?: boolean } = {},
  ): this {
    return this.#add(
      'createAssist',
      name,
      component as ComponentType<never>,
      options.replace === true,
    );
  }

  /** The create assistants, in registration order. */
  createAssists(): readonly ComponentType<CreateAssistProps>[] {
    return [...this.#entries.createAssist.values()] as ComponentType<CreateAssistProps>[];
  }

  /** Controls in every list's bar of selected rows; each decides whether it applies to the model. */
  registerSelectionAction(
    name: string,
    component: ComponentType<SelectionActionProps>,
    options: { readonly replace?: boolean } = {},
  ): this {
    return this.#add(
      'selectionAction',
      name,
      component as ComponentType<never>,
      options.replace === true,
    );
  }

  /** The selection actions, in registration order. */
  selectionActions(): readonly ComponentType<SelectionActionProps>[] {
    return [...this.#entries.selectionAction.values()] as ComponentType<SelectionActionProps>[];
  }

  /** Controls beside every phone number shown in display (Phone's Call). */
  registerPhoneAction(
    name: string,
    component: ComponentType<PhoneActionProps>,
    options: { readonly replace?: boolean } = {},
  ): this {
    return this.#add(
      'phoneAction',
      name,
      component as ComponentType<never>,
      options.replace === true,
    );
  }

  /** The phone actions, in registration order. */
  phoneActions(): readonly ComponentType<PhoneActionProps>[] {
    return [...this.#entries.phoneAction.values()] as ComponentType<PhoneActionProps>[];
  }

  page(name: string): ComponentType<PageProps> | undefined {
    return this.#entries.page.get(name) as ComponentType<PageProps> | undefined;
  }

  /** A copy, for an app that changes entries without touching the defaults. */
  clone(): Registry {
    const copy = new Registry();
    for (const kind of [
      'view',
      'widget',
      'component',
      'page',
      'header',
      'searchAssist',
      'chatterAssist',
      'createAssist',
      'selectionAction',
      'phoneAction',
    ] as const)
      for (const [name, c] of this.#entries[kind]) copy.#entries[kind].set(name, c);
    return copy;
  }
}
