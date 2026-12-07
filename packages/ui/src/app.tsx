/**
 * The Kosh back-office app (RFC 0007): TanStack Router routes from apps, menus and actions, TanStack Query for
 * server state, the shell (launcher, menus filtered by the server, company, language, theme), and the view
 * renderers from the registry. Search state lives in the URL (`?view=kanban&q=...`), so deep links and the back
 * button work.
 *
 * Routes: `/login`, `/` (launcher), `/:app` (first menu entry), `/:app/a/:action` (list / kanban),
 * `/:app/a/:action/:id` (form; `new` for a new record).
 */

import { compileSearch, decodeSearch, encodeSearch, type SearchState } from '@kosh/search';
import type { ClientAction, Condition, ViewType, WindowAction } from '@kosh/views';
import {
  onlineManager,
  QueryClient,
  QueryClientProvider,
  useQuery,
  useQueryClient,
} from '@tanstack/react-query';
import { PersistQueryClientProvider } from '@tanstack/react-query-persist-client';
import {
  createRootRoute,
  createRoute,
  createRouter,
  Link,
  Navigate,
  Outlet,
  RouterProvider,
  useNavigate,
  useParams,
  useSearch,
} from '@tanstack/react-router';
import type { i18n } from 'i18next';
import {
  Building2,
  CalendarDays,
  ChartColumn,
  ChartGantt,
  ChevronDown,
  ChevronRight,
  ChevronsUpDown,
  Columns3,
  Grid2x2,
  House,
  Languages,
  LayoutDashboard,
  List,
  LogOut,
  Map as MapIcon,
  Monitor,
  Moon,
  Network,
  PanelLeft,
  Plus,
  Search,
  Sheet,
  Sun,
  Table2,
} from 'lucide-react';
import { Direction } from 'radix-ui';
import {
  createContext,
  type ReactElement,
  type ReactNode,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useReducer,
  useRef,
  useState,
} from 'react';
import { I18nextProvider, useTranslation } from 'react-i18next';
import { ApiError, type CurrentUser, type KoshApi, type MenuNode } from './api.js';
import { Avatar, imageUrl } from './components/Avatar.js';
import { Explain } from './components/Explain.js';
import {
  Alert,
  Button,
  Menu,
  MenuCheckboxItem,
  MenuContent,
  MenuItem,
  MenuLabel,
  MenuSeparator,
  MenuTrigger,
  Spinner,
} from './components/primitives.js';
import { KoshProvider, type ThemeChoice, useKosh } from './context.js';
import { DesignProvider } from './design.js';
import { addMessages, createI18n, directionOf } from './i18n/index.js';
import { LANGUAGES } from './i18n/messages.js';
import { cn } from './lib/cn.js';
import { FormSkeleton } from './motion.js';
import {
  claimOfflineCache,
  createOfflinePersister,
  dropOfflineCache,
  OFFLINE_MAX_AGE_MS,
  offlinePersistOptions,
} from './offline/persist.js';
import { OfflineQueue } from './offline/queue.js';
import { type Prefill, setPrefill, takePrefill } from './prefill.js';
import { onAppUpdate, registerServiceWorker } from './pwa/register.js';
import { createRealtimeClient, type RealtimeClient } from './realtime.js';
import type { Registry } from './registry.js';
import { SearchBar } from './search/SearchBar.js';
import { ViewTabs } from './search/ViewTabs.js';
import { Activate } from './shell/Activate.js';
import { CommandPalette, PaletteContext } from './shell/CommandPalette.js';
import { Consent } from './shell/Consent.js';
import { Home } from './shell/Home.js';
import { Login } from './shell/Login.js';
import { OfflineMenu } from './shell/OfflineMenu.js';
import { Forgot, Reset } from './shell/PasswordReset.js';
import { RouteError } from './shell/RouteError.js';
import { rememberRecord } from './shell/recent.js';
import { Sidebar, SidebarDrawer, useSidebarCollapsed } from './shell/Sidebar.js';
import { ShortcutsHelp, useShortcuts } from './shell/shortcuts.js';
import { TwoFactorSetup } from './shell/TwoFactorSetup.js';
import { ToastProvider, useToast } from './shell/toast.js';
import { neighbours, onListRemembered } from './views/listMemory.js';

interface Services {
  readonly api: KoshApi;
  readonly registry: Registry;
  /** Live updates and presence (absent without a browser WebSocket, e.g. in tests). */
  readonly realtime?: RealtimeClient;
  /** Changes saved offline (absent without IndexedDB). */
  readonly offline?: OfflineQueue;
  readonly persister?: ReturnType<typeof createOfflinePersister>;
  readonly i18n: i18n;
  readonly lang: string;
  setLang(lang: string): void;
}

/**
 * Inside the shell, for the signed-in user: claims the device's cache for them, loads their queue of changes,
 * sends it when the network is back, registers the service worker and offers the reload of a new version.
 */
function OfflineAgent({ uid }: { readonly uid: number }): null {
  const { offline } = useServices();
  const queryClient = useQueryClient();
  const toast = useToast();
  const { t } = useTranslation();
  useEffect(() => {
    void claimOfflineCache(queryClient, uid);
  }, [queryClient, uid]);
  useEffect(
    () =>
      onAppUpdate((reload) =>
        toast({
          title: t('offline.newVersion'),
          tone: 'info',
          duration: 60_000,
          action: { label: t('offline.reload'), run: reload },
        }),
      ),
    [toast, t],
  );
  useEffect(() => {
    if (offline === undefined) return;
    let alive = true;
    const sync = async () => {
      await offline.setUser(uid);
      if (!alive || !onlineManager.isOnline() || offline.snapshot().length === 0) return;
      const result = await offline.sync();
      if (!alive || result.offline) return;
      if (result.synced > 0) {
        toast({ title: t('offline.synced', { count: result.synced }) });
        await queryClient.invalidateQueries();
      }
      if (result.attention > 0)
        toast({ title: t('offline.needsAttention', { count: result.attention }), tone: 'danger' });
    };
    void sync();
    const unsubscribe = onlineManager.subscribe((online) => {
      if (!alive) return;
      if (online) void sync();
      else
        toast({
          title: t('offline.nowOffline'),
          description: t('offline.offlineHint'),
          tone: 'info',
        });
    });
    return () => {
      alive = false;
      unsubscribe();
      void offline.setUser(null);
    };
  }, [offline, uid, queryClient, toast, t]);
  return null;
}

const ServicesContext = createContext<Services | null>(null);

function useServices(): Services {
  const value = useContext(ServicesContext);
  if (value === null) throw new Error('Shutro ERP routes render inside <KoshApp>.');
  return value;
}

/** The app's language and its switch (as the language menu does: direction, the server's labels). */
export function useLanguage(): { readonly lang: string; setLang(lang: string): void } {
  const { lang, setLang } = useServices();
  return { lang, setLang };
}

// ------------------------------------------------------------------------------------------------- shell

function firstAction(menus: readonly MenuNode[]): MenuNode | undefined {
  for (const m of menus) {
    if (m.action !== undefined) return m;
    const child = firstAction(m.children);
    if (child !== undefined) return child;
  }
  return undefined;
}

function ThemeMenu(): ReactElement {
  const { t } = useTranslation();
  const { theme, setTheme, density, setDensity } = useKosh();
  const icons = { light: Sun, dark: Moon, system: Monitor } as const;
  const Icon = icons[theme];
  return (
    <Menu>
      <MenuTrigger asChild>
        <Button variant="ghost" size="icon" aria-label={t('shell.theme')}>
          <Icon aria-hidden />
        </Button>
      </MenuTrigger>
      <MenuContent>
        <MenuLabel>{t('shell.theme')}</MenuLabel>
        {(['light', 'dark', 'system'] as ThemeChoice[]).map((choice) => (
          <MenuCheckboxItem
            key={choice}
            checked={theme === choice}
            onCheckedChange={() => setTheme(choice)}
          >
            {t(`shell.${choice}`)}
          </MenuCheckboxItem>
        ))}
        <MenuSeparator />
        <MenuLabel>{t('shell.density')}</MenuLabel>
        {(['comfortable', 'compact'] as const).map((choice) => (
          <MenuCheckboxItem
            key={choice}
            checked={density === choice}
            onCheckedChange={() => setDensity(choice)}
          >
            {t(`views.${choice}`)}
          </MenuCheckboxItem>
        ))}
      </MenuContent>
    </Menu>
  );
}

function LanguageMenu(): ReactElement {
  const { t } = useTranslation();
  const { lang, setLang } = useServices();
  return (
    <Menu>
      <MenuTrigger asChild>
        <Button variant="ghost" size="icon" aria-label={t('shell.language')}>
          <Languages aria-hidden />
        </Button>
      </MenuTrigger>
      <MenuContent>
        <MenuLabel>{t('shell.language')}</MenuLabel>
        {LANGUAGES.map((l) => (
          <MenuCheckboxItem
            key={l.code}
            checked={lang === l.code}
            onCheckedChange={() => setLang(l.code)}
          >
            <span lang={l.code.replace('_', '-')}>{l.name}</span>
          </MenuCheckboxItem>
        ))}
      </MenuContent>
    </Menu>
  );
}

/** The company at the top of the sidebar: its initial and name, or the switcher when the user has several. */
function CompanyBlock({
  me,
  company,
  collapsed,
  onChange,
}: {
  readonly me: CurrentUser;
  readonly company: number;
  readonly collapsed: boolean;
  readonly onChange: (id: number) => void;
}): ReactElement {
  const { t } = useTranslation();
  const { api } = useServices();
  const navigate = useNavigate();
  const names = useQuery({
    queryKey: ['names', 'res.company', me.companies],
    queryFn: () => api.names('res.company', { ids: me.companies }),
    enabled: me.companies.length > 0,
  });
  const name = names.data?.find((c) => c.id === company)?.displayName ?? t('app.name');
  // The company's logo, else its initial.
  const badge = (
    <Avatar
      name={name.slice(0, 1)}
      src={imageUrl('company', company, me.logos?.[String(company)])}
      shape="square"
      className="font-semibold"
    />
  );
  const several = me.companies.length > 1;
  // Nothing to switch to and nothing to manage: the company's name only.
  if (!several && !me.administrator)
    return collapsed ? (
      <span title={name}>{badge}</span>
    ) : (
      <div className="flex items-center gap-2.5 px-1 py-1">
        {badge}
        <span className="truncate text-sm font-semibold">{name}</span>
      </div>
    );
  // A menu: the companies to switch to (also in the palette: "Switch to …"), and for administrators the Companies
  // page, where companies are added — so a one-company installation still shows where multi-company starts.
  return (
    <Menu>
      <MenuTrigger asChild>
        <button
          type="button"
          aria-label={t(several ? 'shell.switchCompany' : 'shell.companyMenu', { name })}
          title={collapsed ? name : undefined}
          className={
            collapsed
              ? 'rounded-md hover:bg-muted'
              : 'flex w-full items-center gap-2.5 rounded-md px-1 py-1 text-start hover:bg-muted'
          }
        >
          {badge}
          {collapsed ? null : (
            <>
              <span className="min-w-0 flex-1 truncate text-sm font-semibold">{name}</span>
              <ChevronsUpDown className="size-4 shrink-0 text-muted-foreground" aria-hidden />
            </>
          )}
        </button>
      </MenuTrigger>
      <MenuContent align="start" className="w-64">
        <MenuLabel>{t('shell.company')}</MenuLabel>
        {(names.data ?? []).map((c) => (
          <MenuCheckboxItem
            key={c.id}
            checked={c.id === company}
            onCheckedChange={() => {
              if (c.id !== company) onChange(c.id);
            }}
          >
            <span className="flex items-center gap-2">
              <span
                aria-hidden
                className="grid size-5 place-items-center rounded bg-muted text-[10px] font-semibold"
              >
                {c.displayName.slice(0, 1).toUpperCase()}
              </span>
              {c.displayName}
            </span>
          </MenuCheckboxItem>
        ))}
        {me.administrator ? (
          <>
            <MenuSeparator />
            <MenuItem
              onSelect={() =>
                void navigate({
                  to: '/$app/a/$action',
                  params: { app: 'settings', action: 'settings.action_companies' },
                })
              }
            >
              <Building2 aria-hidden />
              {t(several ? 'shell.manageCompanies' : 'shell.addCompany')}
            </MenuItem>
          </>
        ) : null}
      </MenuContent>
    </Menu>
  );
}

/** The user at the bottom of the sidebar: their pages and signing out. */
/** What the corner menu adds (the home page has no sidebar or page bar): the companies to switch between. */
interface CornerOptions {
  readonly companies: readonly { readonly id: number; readonly name: string }[];
  readonly current: number;
  readonly onSwitch: (id: number) => void;
}

function UserMenu({
  user,
  collapsed,
  corner,
}: {
  readonly user: CurrentUser;
  readonly collapsed: boolean;
  /** The home page's account menu (top corner): also the language, the theme and the companies. */
  readonly corner?: CornerOptions;
}): ReactElement {
  const { t } = useTranslation();
  const { api, registry, persister, lang, setLang } = useServices();
  const { theme, setTheme, density, setDensity, developer, canDevelop, setDeveloper } = useKosh();
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const [peekOn, setPeekOn] = useState(() => readFlag('kosh.peek'));
  const [autosaveOn, setAutosaveOn] = useState(() => readFlag('kosh.autosave'));
  return (
    <Menu>
      <MenuTrigger asChild>
        <button
          type="button"
          aria-label={user.name}
          data-kosh-account={corner === undefined ? 'sidebar' : 'corner'}
          className={cn(
            'flex min-w-0 items-center gap-2 rounded-md px-1.5 py-1.5 text-sm hover:bg-muted',
            corner === undefined ? 'w-full' : 'rounded-full border bg-surface pe-3',
            collapsed && 'justify-center',
          )}
        >
          <Avatar name={user.name} src={imageUrl('user', user.id, user.avatar)} />
          {collapsed ? null : <span className="truncate">{user.name}</span>}
          {corner === undefined ? null : (
            <ChevronDown className="size-3.5 text-muted-foreground" aria-hidden />
          )}
        </button>
      </MenuTrigger>
      <MenuContent
        align={corner === undefined ? 'start' : 'end'}
        side={corner === undefined ? 'top' : 'bottom'}
        className={corner === undefined ? undefined : 'max-h-[80vh] w-64 overflow-y-auto'}
      >
        <MenuLabel>
          {user.name}
          <span className="block text-xs font-normal text-muted-foreground">{user.login}</span>
        </MenuLabel>
        {registry.userPages().map((p) => (
          <MenuItem
            key={p.name}
            onSelect={() => void navigate({ to: '/me/$page', params: { page: p.name } })}
          >
            {t(p.label)}
          </MenuItem>
        ))}
        {canDevelop ? (
          <MenuCheckboxItem checked={developer} onCheckedChange={(on) => setDeveloper(on === true)}>
            {t('explain.developerMode')}
          </MenuCheckboxItem>
        ) : null}
        {/* This browser's way of working (RFC 0033): records beside the list, and changes saved as they are made. */}
        <MenuCheckboxItem
          checked={peekOn}
          onCheckedChange={(on) => setPeekOn(writeFlag('kosh.peek', on === true))}
        >
          {t('shell.peekPreference')}
        </MenuCheckboxItem>
        <MenuCheckboxItem
          checked={autosaveOn}
          onCheckedChange={(on) => setAutosaveOn(writeFlag('kosh.autosave', on === true))}
        >
          {t('shell.autosavePreference')}
        </MenuCheckboxItem>
        {corner === undefined ? null : (
          <>
            {corner.companies.length < 2 && !user.administrator ? null : (
              <>
                <MenuSeparator />
                <MenuLabel>{t('shell.company')}</MenuLabel>
                {corner.companies.length < 2
                  ? null
                  : corner.companies.map((c) => (
                      <MenuCheckboxItem
                        key={c.id}
                        checked={c.id === corner.current}
                        onCheckedChange={() => {
                          if (c.id !== corner.current) corner.onSwitch(c.id);
                        }}
                      >
                        {c.name}
                      </MenuCheckboxItem>
                    ))}
                {user.administrator ? (
                  <MenuItem
                    onSelect={() =>
                      void navigate({
                        to: '/$app/a/$action',
                        params: { app: 'settings', action: 'settings.action_companies' },
                      })
                    }
                  >
                    <Building2 aria-hidden />
                    {t(corner.companies.length < 2 ? 'shell.addCompany' : 'shell.manageCompanies')}
                  </MenuItem>
                ) : null}
              </>
            )}
            <MenuSeparator />
            <MenuLabel>{t('shell.language')}</MenuLabel>
            {LANGUAGES.map((l) => (
              <MenuCheckboxItem
                key={l.code}
                checked={lang === l.code}
                onCheckedChange={() => setLang(l.code)}
              >
                <span lang={l.code.replace('_', '-')}>{l.name}</span>
              </MenuCheckboxItem>
            ))}
            <MenuSeparator />
            <MenuLabel>{t('shell.theme')}</MenuLabel>
            {(['light', 'dark', 'system'] as ThemeChoice[]).map((choice) => (
              <MenuCheckboxItem
                key={choice}
                checked={theme === choice}
                onCheckedChange={() => setTheme(choice)}
              >
                {t(`shell.${choice}`)}
              </MenuCheckboxItem>
            ))}
            <MenuLabel>{t('shell.density')}</MenuLabel>
            {(['comfortable', 'compact'] as const).map((choice) => (
              <MenuCheckboxItem
                key={choice}
                checked={density === choice}
                onCheckedChange={() => setDensity(choice)}
              >
                {t(`views.${choice}`)}
              </MenuCheckboxItem>
            ))}
          </>
        )}
        <MenuSeparator />
        <MenuItem
          onSelect={async () => {
            await api.logout();
            queryClient.clear();
            await dropOfflineCache(persister);
            await navigate({ to: '/login' });
          }}
        >
          <LogOut className="size-4" aria-hidden />
          {t('auth.signOut')}
        </MenuItem>
      </MenuContent>
    </Menu>
  );
}

function Shell(): ReactElement {
  const { api, registry, lang, realtime, offline } = useServices();
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  const params = useParams({ strict: false }) as {
    app?: string;
    action?: string;
    page?: string;
  };
  const me = useQuery({ queryKey: ['me'], queryFn: () => api.me(), retry: false });
  const [company, setCompany] = useState<number | undefined>(undefined);
  const [palette, setPalette] = useState(false);
  const [help, setHelp] = useState(false);
  const [drawer, setDrawer] = useState(false);
  const [collapsed, setCollapsed] = useSidebarCollapsed();
  const shortcutHandlers = useMemo(
    () => ({
      palette: () => setPalette(true),
      help: () => setHelp(true),
      sidebar: () => setCollapsed(!collapsed),
    }),
    [collapsed, setCollapsed],
  );
  useShortcuts(shortcutHandlers);
  const openHelp = useCallback(() => setHelp(true), []);
  const openPalette = useCallback(() => setPalette(true), []);
  const apps = useQuery({
    queryKey: ['apps', company],
    queryFn: () => api.apps(),
    enabled: me.isSuccess && me.data.twoFactorSetupRequired !== true,
  });
  const companyNames = useQuery({
    queryKey: ['names', 'res.company', me.data?.companies],
    queryFn: () => api.names('res.company', { ids: me.data?.companies ?? [] }),
    enabled: (me.data?.companies.length ?? 0) > 1,
  });
  const menus = useQuery({
    queryKey: ['menus', params.app, company],
    queryFn: () => api.menus(params.app),
    enabled: me.isSuccess && me.data.twoFactorSetupRequired !== true && params.app !== undefined,
  });
  if (me.error instanceof ApiError && me.error.status === 401) return <Navigate to="/login" />;
  // A failed refresh keeps the last answer (offline, the server down): the cached screens stay usable.
  if (me.isError && me.data === undefined) return <Alert>{me.error.message}</Alert>;
  if (me.data === undefined) return <Spinner label={t('app.loading')} />;
  // The policy asks everyone for a second factor (RFC 0019 §3.5): nothing else until it is set up.
  if (me.data.twoFactorSetupRequired === true) return <TwoFactorSetup api={api} />;
  const user = me.data;
  const current = company ?? user.company ?? user.companies[0] ?? 0;
  const app = apps.data?.find((a) => a.code === params.app);
  // A page of the user menu (`/me/<page>`): the page bar names it.
  const userPage =
    params.page === undefined
      ? undefined
      : registry.userPages().find((p) => p.name === params.page);
  /** The open section's label (the menu entry of the current action), for the page bar. */
  const section = (() => {
    const walk = (nodes: readonly MenuNode[]): string | undefined => {
      for (const n of nodes) {
        if (n.action !== undefined && n.action === params.action) return n.label;
        const found = walk(n.children);
        if (found !== undefined) return found;
      }
      return undefined;
    };
    return params.action === undefined ? undefined : walk(menus.data ?? []);
  })();
  const switchCompany = (id: number) => {
    setPalette(false);
    api.setCompany(id);
    setCompany(id);
    void queryClient.invalidateQueries();
  };
  const sidebar = (inDrawer: boolean) => (
    <Sidebar
      api={api}
      apps={apps.data ?? []}
      current={params.app}
      company={current}
      collapsed={inDrawer ? false : collapsed}
      onCollapse={inDrawer ? undefined : setCollapsed}
      onSearch={() => {
        setDrawer(false);
        setPalette(true);
      }}
      top={
        <CompanyBlock
          me={user}
          company={current}
          collapsed={inDrawer ? false : collapsed}
          onChange={switchCompany}
        />
      }
      bottom={<UserMenu user={user} collapsed={inDrawer ? false : collapsed} />}
      onNavigate={inDrawer ? () => setDrawer(false) : undefined}
    />
  );
  return (
    <KoshProvider
      api={api}
      registry={registry}
      uid={user.id}
      companyId={current}
      lang={lang}
      tz={Intl.DateTimeFormat().resolvedOptions().timeZone}
      grouping={user.groupings?.[String(current)] ?? 'international'}
      accent={user.accents?.[String(current)] ?? null}
      {...(realtime === undefined ? {} : { realtime })}
      {...(offline === undefined ? {} : { offline })}
      switchCompany={switchCompany}
      canDevelop={user.developer === true}
    >
      <ToastProvider>
        <DesignProvider>
          <OfflineAgent uid={user.id} />
          <PaletteContext.Provider value={openPalette}>
            <a
              href="#content"
              className="sr-only focus:not-sr-only focus:absolute focus:start-2 focus:top-2 focus:z-50 focus:rounded focus:bg-surface focus:px-3 focus:py-2"
            >
              {t('shell.skip')}
            </a>
            {params.app === undefined ? (
              // The home page and the user's own pages: no sidebar, no page bar; the account menu in the corner.
              <div className="flex min-h-screen flex-col">
                <div className="flex h-14 items-center gap-2 px-4 lg:px-6">
                  {userPage === undefined ? null : (
                    <Link
                      to="/"
                      className="flex items-center gap-1.5 rounded-md px-2 py-1 text-sm text-muted-foreground hover:bg-muted hover:text-foreground"
                    >
                      <House className="size-4" aria-hidden />
                      {t('shell.home')}
                    </Link>
                  )}
                  <span className="flex-1" />
                  {registry
                    .headerItems()
                    .filter((item) => item.home)
                    .map(({ name, component: Item }) => (
                      <Item key={name} api={api} />
                    ))}
                  <UserMenu
                    user={user}
                    collapsed={false}
                    corner={{
                      companies: (companyNames.data ?? []).map((c) => ({
                        id: c.id,
                        name: c.displayName,
                      })),
                      current,
                      onSwitch: switchCompany,
                    }}
                  />
                </div>
                {user.administratorNeedsSecondFactor ? (
                  <div className="px-4 pt-3">
                    <Alert tone="info">{t('auth.adminNeeds2fa')}</Alert>
                  </div>
                ) : null}
                <main id="content" className="mx-auto w-full max-w-[100rem] flex-1 p-4 lg:p-6">
                  <Outlet />
                </main>
              </div>
            ) : (
              <div className="flex min-h-screen">
                <aside
                  aria-label={t('shell.sidebar')}
                  className={cn(
                    'sticky top-0 hidden h-screen shrink-0 border-e bg-surface transition-[width] lg:block',
                    collapsed ? 'w-14' : 'w-60',
                  )}
                >
                  {sidebar(false)}
                </aside>
                <SidebarDrawer open={drawer} onOpenChange={setDrawer}>
                  {sidebar(true)}
                </SidebarDrawer>
                <div className="flex min-w-0 flex-1 flex-col">
                  {/* Solid, no backdrop filter: a filter would make the bar the box of fixed panels inside it (chat). */}
                  <header className="sticky top-0 z-30 border-b bg-surface">
                    <div className="flex h-12 items-center gap-2 px-3 lg:px-4">
                      <Button
                        variant="ghost"
                        size="icon"
                        className="lg:hidden"
                        aria-label={t('shell.openMenu')}
                        onClick={() => setDrawer(true)}
                      >
                        <PanelLeft className="rtl:rotate-180" aria-hidden />
                      </Button>
                      <nav
                        aria-label={t('shell.location')}
                        className="flex min-w-0 flex-1 items-center gap-1.5 text-sm"
                      >
                        {app === undefined ? (
                          <span className="font-semibold">
                            {userPage !== undefined
                              ? t(userPage.label)
                              : params.app === undefined
                                ? t('shell.home')
                                : t('app.name')}
                          </span>
                        ) : (
                          <>
                            <Link
                              to="/$app"
                              params={{ app: app.code }}
                              className="font-semibold hover:underline"
                            >
                              {app.label}
                            </Link>
                            {section === undefined ? null : (
                              <>
                                <ChevronRight
                                  className="size-3.5 text-muted-foreground rtl:rotate-180"
                                  aria-hidden
                                />
                                <Link
                                  to="/$app/a/$action"
                                  params={{ app: app.code, action: params.action ?? '' }}
                                  className="truncate text-muted-foreground hover:text-foreground hover:underline"
                                >
                                  {section}
                                </Link>
                              </>
                            )}
                          </>
                        )}
                      </nav>
                      <Button
                        variant="ghost"
                        size="icon"
                        className="lg:hidden"
                        aria-label={t('palette.button')}
                        onClick={() => setPalette(true)}
                      >
                        <Search aria-hidden />
                      </Button>
                      <OfflineMenu />
                      {registry.headerItems().map(({ name, component: Item }) => (
                        <Item key={name} api={api} />
                      ))}
                      <LanguageMenu />
                      <ThemeMenu />
                    </div>
                  </header>
                  {user.administratorNeedsSecondFactor ? (
                    <div className="px-4 pt-3">
                      <Alert tone="info">{t('auth.adminNeeds2fa')}</Alert>
                    </div>
                  ) : null}
                  <main id="content" className="mx-auto w-full max-w-[100rem] flex-1 p-4 lg:p-6">
                    <Outlet />
                  </main>
                </div>
              </div>
            )}
            <CommandPalette
              open={palette}
              onOpenChange={setPalette}
              api={api}
              onShortcuts={openHelp}
              companies={(companyNames.data ?? [])
                .filter((c) => c.id !== current)
                .map((c) => ({ id: c.id, name: c.displayName }))}
              onSwitchCompany={switchCompany}
            />
            <ShortcutsHelp open={help} onOpenChange={setHelp} />
          </PaletteContext.Provider>
        </DesignProvider>
      </ToastProvider>
    </KoshProvider>
  );
}

function AppHome(): ReactElement {
  const { api } = useServices();
  const { t } = useTranslation();
  const { app } = useParams({ strict: false }) as { app: string };
  const menus = useQuery({ queryKey: ['menus', app], queryFn: () => api.menus(app) });
  if (menus.isPending) return <Spinner label={t('app.loading')} />;
  const first = firstAction(menus.data ?? []);
  if (first?.action === undefined)
    return <p className="p-6 text-muted-foreground">{t('app.notFound')}</p>;
  return <Navigate to="/$app/a/$action" params={{ app, action: first.action }} replace />;
}

// ------------------------------------------------------------------------------------------------- views

function useAction(id: string) {
  const { api } = useServices();
  return useQuery({ queryKey: ['action', id], queryFn: () => api.action(id) });
}

/** The action when it is a window action (the record pages only open those). */
function useWindowAction(id: string) {
  const query = useAction(id);
  const data: WindowAction | undefined =
    query.data === undefined || query.data.type === 'client' ? undefined : query.data;
  return { isError: query.isError, error: query.error, data };
}

function useServedView(action: WindowAction | undefined, type: ViewType) {
  const { api } = useServices();
  const viewId = action?.viewIds?.[type];
  return useQuery({
    queryKey: ['view', action?.model, type, viewId],
    queryFn: () =>
      viewId === undefined ? api.viewFor(action?.model as string, type) : api.view(viewId),
    enabled: action !== undefined,
  });
}

interface ActionSearch {
  readonly view?: string;
  readonly q?: string;
  /** The record open in the peek panel beside the view (RFC 0033 §3.2). */
  readonly peek?: number;
}

/** A client action: the page a module registered (RFC 0008). */
function ClientPage({ action }: { readonly action: ClientAction }): ReactElement {
  const { registry, api } = useServices();
  const { t } = useTranslation();
  const params = useParams({ strict: false }) as { app?: string; action?: string };
  const Page = registry.page(action.page);
  if (Page === undefined) return <Alert>{t('app.unknownPage', { page: action.page })}</Alert>;
  return (
    <Page
      api={api}
      {...(action.label === undefined ? {} : { label: action.label })}
      {...(params.app === undefined ? {} : { app: params.app })}
      {...(params.action === undefined ? {} : { action: params.action })}
    />
  );
}

function ActionPage(): ReactElement {
  const { action: actionId } = useParams({ strict: false }) as { action: string };
  const action = useAction(actionId);
  if (action.data?.type === 'client') return <ClientPage action={action.data} />;
  return <WindowActionPage />;
}

function WindowActionPage(): ReactElement {
  const { registry, api } = useServices();
  const { t } = useTranslation();
  const navigate = useNavigate();
  const { app, action: actionId } = useParams({ strict: false }) as { app: string; action: string };
  const search = useSearch({ strict: false }) as ActionSearch;
  const action = useWindowAction(actionId);
  const types: ViewType[] = (action.data?.views ?? []).filter((v) => v !== 'form');
  const type = (types.includes(search.view as ViewType) ? search.view : types[0]) as
    | ViewType
    | undefined;
  const served = useServedView(action.data, type ?? 'list');
  const spec = useQuery({
    queryKey: ['search', action.data?.model],
    queryFn: () => api.search(action.data?.model as string),
    enabled: action.data !== undefined,
  });
  // A failed refresh keeps what the device has (offline): only a screen with nothing to show says so.
  // Peeking is read again when the person turns it on or off (their account menu).
  const [, preferencesChanged] = useReducer((n: number) => n + 1, 0);
  useEffect(() => {
    window.addEventListener(PREFERENCES_EVENT, preferencesChanged);
    return () => window.removeEventListener(PREFERENCES_EVENT, preferencesChanged);
  }, []);
  if (action.error !== null && action.data === undefined)
    return <Alert>{action.error.message}</Alert>;
  if (served.isError && served.data === undefined) return <Alert>{served.error.message}</Alert>;
  if (
    action.data === undefined ||
    served.data === undefined ||
    spec.data === undefined ||
    type === undefined
  )
    return <Spinner label={t('app.loading')} />;
  const model = action.data.model;
  const state: SearchState =
    search.q === undefined
      ? action.data.defaultFilters === undefined
        ? {}
        : { filters: [...action.data.defaultFilters] }
      : decodeSearch(search.q);
  let compiled: ReturnType<typeof compileSearch>;
  try {
    compiled = compileSearch(spec.data, state, action.data.domain);
  } catch {
    compiled = compileSearch(spec.data, {}, action.data.domain); // a stale link: drop what no longer exists
  }
  const fields = served.data.fields[model] ?? {};
  const labels = Object.fromEntries(
    [...spec.data.fields, ...(spec.data.groupBy ?? [])].map((key) => {
      const head = key.split(/[.:]/)[0] as string;
      return [key, fields[head]?.label ?? head];
    }),
  );
  const setState = (next: SearchState) =>
    void navigate({
      to: '/$app/a/$action',
      params: { app, action: actionId },
      search: { ...search, q: encodeSearch(next) || undefined } as never,
    });
  const openFull = (id: number | 'new') =>
    void navigate({ to: '/$app/a/$action/$id', params: { app, action: actionId, id: String(id) } });
  // A row of a list or a board opens beside it (the peek panel): the view keeps its place, its scroll and its
  // selection. New records, phones and views other than lists and boards open the full page.
  const peeks =
    (type === 'list' || type === 'kanban') && action.data.views.includes('form') && peekEnabled();
  const setPeek = (id: number | undefined) =>
    void navigate({
      to: '/$app/a/$action',
      params: { app, action: actionId },
      search: { ...search, peek: id } as never,
      replace: search.peek !== undefined && id !== undefined,
    });
  const open = (id: number | 'new') => (id === 'new' || !peeks ? openFull(id) : setPeek(id));
  const Renderer = registry.view(served.data.view.component ?? type);
  const icons = {
    list: List,
    kanban: Columns3,
    pivot: Table2,
    graph: ChartColumn,
    calendar: CalendarDays,
    gantt: ChartGantt,
    map: MapIcon,
    hierarchy: Network,
    cohort: Grid2x2,
    spreadsheet: Sheet,
    dashboard: LayoutDashboard,
  } as const;
  const drill = (domain: Condition) => {
    // The records behind a cell: the list with the search plus the cell's domain (group-bys dropped).
    const custom = state.custom === undefined ? domain : { and: [state.custom, domain] };
    void navigate({
      to: '/$app/a/$action',
      params: { app, action: actionId },
      search: {
        view: types.includes('list') ? 'list' : types[0],
        q: encodeSearch({ ...state, groupBy: [], custom }) || undefined,
      } as never,
    });
  };
  return (
    <section className="grid gap-3" aria-labelledby="action-title">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex min-w-0 flex-wrap items-center gap-2">
          <h1 id="action-title" className="text-lg font-semibold">
            <Explain model={model} target={{ model: true }}>
              {action.data.label ?? served.data.view.label ?? model}
            </Explain>
          </h1>
          {served.data.operations.create && action.data.views.includes('form') ? (
            <>
              <Button variant="primary" size="sm" data-kosh-new onClick={() => open('new')}>
                <Plus aria-hidden />
                {t('views.new')}
              </Button>
              {registry.createAssists().map((Assist, i) => (
                <Assist
                  // biome-ignore lint/suspicious/noArrayIndexKey: registered once at start, never reordered
                  key={i}
                  api={api}
                  model={model}
                  onCreate={(values, proposed) => {
                    setPrefill(actionId, { values, proposed });
                    open('new');
                  }}
                />
              ))}
            </>
          ) : null}
        </div>
        {types.length > 1 ? (
          <fieldset className="flex gap-1">
            <legend className="sr-only">{t('shortcuts.views')}</legend>
            {types.map((v, index) => {
              const Icon = icons[v as keyof typeof icons] ?? List;
              return (
                <Button
                  key={v}
                  data-kosh-view={index < 9 ? String(index + 1) : undefined}
                  title={index < 9 ? `${t(`views.${v}`)} (Alt+${index + 1})` : undefined}
                  size="icon"
                  variant={v === type ? 'primary' : 'secondary'}
                  aria-pressed={v === type}
                  aria-label={t(`views.${v}`)}
                  onClick={() =>
                    void navigate({
                      to: '/$app/a/$action',
                      params: { app, action: actionId },
                      search: { ...search, view: v } as never,
                    })
                  }
                >
                  <Icon aria-hidden />
                </Button>
              );
            })}
          </fieldset>
        ) : null}
      </div>
      <ViewTabs model={model} viewType={type} state={state} onChange={setState} />
      <SearchBar
        model={model}
        viewType={type}
        spec={spec.data}
        state={state}
        onChange={setState}
        labels={labels}
      />
      {Renderer === undefined ? (
        <Alert>{`No renderer for '${served.data.view.component ?? type}'.`}</Alert>
      ) : (
        <Renderer
          served={served.data}
          where={compiled.where}
          groupBy={compiled.groupBy}
          order={compiled.order}
          onOrder={(order) => setState({ ...state, order })}
          onOpen={open}
          openable={action.data.views.includes('form')}
          onDrill={drill}
        />
      )}
      {search.peek === undefined || !action.data.views.includes('form') ? null : (
        <PeekPanel
          key={search.peek}
          action={action.data}
          recordId={search.peek}
          onClose={() => setPeek(undefined)}
          onPeek={setPeek}
          onFull={() => openFull(search.peek as number)}
        />
      )}
    </section>
  );
}

/** A way of working this browser keeps (`'off'` stored when turned off; on by default). */
function readFlag(key: string): boolean {
  try {
    return window.localStorage.getItem(key) !== 'off';
  } catch {
    return true;
  }
}
function writeFlag(key: string, on: boolean): boolean {
  try {
    if (on) window.localStorage.removeItem(key);
    else window.localStorage.setItem(key, 'off');
  } catch {
    // No storage (private mode): the default stays.
  }
  // The open screens read it again (a list that peeks, a form that autosaves).
  window.dispatchEvent(new Event(PREFERENCES_EVENT));
  return on;
}
/** Announced when this browser's way of working changes. */
const PREFERENCES_EVENT = 'kosh-preferences';

/** Peeking is for wide screens, unless this browser turned it off (`localStorage['kosh.peek'] = 'off'`). */
function peekEnabled(): boolean {
  if (typeof window === 'undefined') return false;
  try {
    if (window.localStorage.getItem('kosh.peek') === 'off') return false;
  } catch {
    // No storage (private mode): the default applies.
  }
  return window.matchMedia?.('(min-width: 1024px)').matches ?? false;
}

/**
 * The peek panel (RFC 0033 §3.2): the record's own form beside the view it was opened from. `Esc` closes it,
 * `Alt+↓` / `Alt+↑` peek at the next and previous record of the list, `Ctrl+Enter` opens the full page.
 */
function PeekPanel({
  action,
  recordId,
  onClose,
  onPeek,
  onFull,
}: {
  readonly action: WindowAction;
  readonly recordId: number;
  readonly onClose: () => void;
  readonly onPeek: (id: number) => void;
  readonly onFull: () => void;
}): ReactElement {
  const { registry } = useServices();
  const { t } = useTranslation();
  const served = useServedView(action, 'form');
  // The list beside the panel may load (or reorder) after the panel: its neighbours are read again then.
  const [, setListVersion] = useState(0);
  useEffect(() => onListRemembered(() => setListVersion((n) => n + 1)), []);
  const near = neighbours(action.model, recordId);
  const panel = useRef<HTMLElement>(null);
  // biome-ignore lint/correctness/useExhaustiveDependencies: the handlers read the latest neighbours each time
  useEffect(() => {
    const onKey = (e: KeyboardEvent): void => {
      if (e.key === 'Escape' && !e.defaultPrevented) {
        // A dialog or a menu inside the panel closes first: only a bare Escape closes the panel.
        if (document.querySelector('[role="dialog"]:not([data-kosh-peek]), [role="menu"]') !== null)
          return;
        e.preventDefault();
        onClose();
      } else if (e.altKey && e.key === 'ArrowDown' && near?.next !== undefined) {
        e.preventDefault();
        onPeek(near.next);
      } else if (e.altKey && e.key === 'ArrowUp' && near?.prev !== undefined) {
        e.preventDefault();
        onPeek(near.prev);
      } else if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') {
        e.preventDefault();
        onFull();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [recordId, near?.next, near?.prev]);
  const Form =
    served.data === undefined ? undefined : registry.form(served.data.view.component ?? 'form');
  return (
    <aside
      ref={panel}
      data-kosh-peek
      aria-label={t('views.peek')}
      className="kosh-peek fixed inset-y-0 end-0 z-30 flex w-[min(48rem,60vw)] flex-col border-s bg-background shadow-2xl"
    >
      <div className="flex items-center justify-between gap-2 border-b px-3 py-2">
        <div className="flex items-center gap-1">
          <Button
            size="sm"
            variant="ghost"
            disabled={near?.prev === undefined}
            title="Alt+↑"
            onClick={() => near?.prev !== undefined && onPeek(near.prev)}
          >
            {t('views.previous')}
          </Button>
          <Button
            size="sm"
            variant="ghost"
            disabled={near?.next === undefined}
            title="Alt+↓"
            onClick={() => near?.next !== undefined && onPeek(near.next)}
          >
            {t('views.next')}
          </Button>
          {near === undefined ? null : (
            <span className="text-xs tabular-nums text-muted-foreground">
              {near.position} / {near.total}
            </span>
          )}
        </div>
        <div className="flex items-center gap-1">
          <Button size="sm" variant="secondary" title="Ctrl+Enter" onClick={onFull}>
            {t('views.openFull')}
          </Button>
          <Button size="sm" variant="ghost" title="Esc" onClick={onClose}>
            {t('views.close')}
          </Button>
        </div>
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto px-4 pb-6">
        {served.isError ? (
          <Alert>{served.error.message}</Alert>
        ) : Form === undefined || served.data === undefined ? (
          <FormSkeleton label={t('app.loading')} />
        ) : (
          <Form
            served={served.data}
            recordId={recordId}
            onSaved={() => undefined}
            onBack={onClose}
          />
        )}
      </div>
    </aside>
  );
}

/** What the record page needs from the shell: the API, the user, the apps (for breadcrumbs). */
function useRecordContext() {
  const { api } = useServices();
  const { uid } = useKosh();
  const apps = useQuery({ queryKey: ['palette', 'apps'], queryFn: () => api.apps() });
  return { api, uid, apps: apps.data ?? [] };
}

function RecordPage(): ReactElement {
  const { registry } = useServices();
  const { t } = useTranslation();
  const navigate = useNavigate();
  const {
    app,
    action: actionId,
    id,
  } = useParams({ strict: false }) as { app: string; action: string; id: string };
  const action = useWindowAction(actionId);
  const served = useServedView(action.data, 'form');
  const { api, uid, apps } = useRecordContext();
  const model = action.data?.model;
  const recordId = id === 'new' ? 'new' : Number(id);
  // Values proposed for this new record (Fill from a document, a button of another record), taken once per
  // record page: going from one record to another keeps this component, so a state set at mount would miss them.
  const taken = useRef<{ readonly key: string; readonly prefill: Prefill | undefined } | null>(
    null,
  );
  const pageKey = `${actionId}/${id}`;
  if (taken.current?.key !== pageKey)
    taken.current = {
      key: pageKey,
      prefill: recordId === 'new' ? takePrefill(actionId) : undefined,
    };
  const prefill = taken.current.prefill;
  const name = useQuery({
    queryKey: ['names', model, recordId],
    queryFn: () => api.names(model as string, { ids: [recordId as number] }),
    enabled: model !== undefined && recordId !== 'new',
  });
  const title = name.data?.[0]?.displayName;
  useEffect(() => {
    if (model !== undefined && recordId !== 'new' && title !== undefined)
      rememberRecord(uid, { app, action: actionId, model, id: recordId, title });
  }, [uid, app, actionId, model, recordId, title]);
  // A failed refresh keeps what the device has (offline): only a screen with nothing to show says so.
  if (action.error !== null && action.data === undefined)
    return <Alert>{action.error.message}</Alert>;
  if (served.isError && served.data === undefined) return <Alert>{served.error.message}</Alert>;
  if (served.data === undefined) return <Spinner label={t('app.loading')} />;
  const Form = registry.form(served.data.view.component ?? 'form');
  if (Form === undefined) return <Alert>No form renderer.</Alert>;
  const go = (target: number) =>
    void navigate({
      to: '/$app/a/$action/$id',
      params: { app, action: actionId, id: String(target) },
    });
  const near = recordId === 'new' || model === undefined ? undefined : neighbours(model, recordId);
  const appLabel = apps.find((a) => a.code === app)?.label;
  const listLabel = action.data?.label ?? served.data.view.label ?? model ?? '';
  return (
    <Form
      key={id}
      served={served.data}
      recordId={recordId}
      {...(action.data?.defaults === undefined && prefill === undefined
        ? {}
        : { defaults: { ...(action.data?.defaults ?? {}), ...(prefill?.values ?? {}) } })}
      {...(prefill === undefined ? {} : { proposed: prefill.proposed, prefilled: true })}
      crumbs={[
        // The app, then the list; one crumb when they share a name (Contacts › Contacts says nothing more).
        ...(appLabel === undefined || appLabel === listLabel
          ? []
          : [{ label: appLabel, onClick: () => void navigate({ to: '/$app', params: { app } }) }]),
        {
          label: listLabel,
          onClick: () =>
            void navigate({ to: '/$app/a/$action', params: { app, action: actionId } }),
        },
      ]}
      {...(near === undefined
        ? {}
        : {
            pager: {
              position: near.position,
              total: near.total,
              ...(near.prev === undefined ? {} : { onPrev: () => go(near.prev as number) }),
              ...(near.next === undefined ? {} : { onNext: () => go(near.next as number) }),
            },
          })}
      onSaved={(saved) =>
        void navigate({
          to: '/$app/a/$action/$id',
          params: { app, action: actionId, id: String(saved) },
          replace: true,
        })
      }
      onBack={() => void navigate({ to: '/$app/a/$action', params: { app, action: actionId } })}
    />
  );
}

/** A deep link (emails, chat): opens the record where this user may open it. */
function OpenRecordPage(): ReactElement {
  const { api } = useServices();
  const { t } = useTranslation();
  const { model, id } = useParams({ strict: false }) as { model: string; id: string };
  const routes = useQuery({ queryKey: ['routes'], queryFn: () => api.routes() });
  if (routes.isPending) return <Spinner label={t('app.loading')} />;
  const route = routes.data?.[model];
  if (route?.app === undefined) return <Alert>{t('app.notFound')}</Alert>;
  return (
    <Navigate
      to="/$app/a/$action/$id"
      params={{ app: route.app, action: route.action, id }}
      replace
    />
  );
}

/** A model's list where this user may open it (the explain popovers' relation links, RFC 0031 §3.1). */
function OpenModelPage(): ReactElement {
  const { api } = useServices();
  const { t } = useTranslation();
  const { model } = useParams({ strict: false }) as { model: string };
  const routes = useQuery({ queryKey: ['routes'], queryFn: () => api.routes() });
  if (routes.isPending) return <Spinner label={t('app.loading')} />;
  const route = routes.data?.[model];
  if (route?.app === undefined) return <Alert>{t('app.notFound')}</Alert>;
  return (
    <Navigate to="/$app/a/$action" params={{ app: route.app, action: route.action }} replace />
  );
}

function ForgotPage(): ReactElement {
  return <Forgot api={useServices().api} />;
}

function ResetPage(): ReactElement {
  return <Reset api={useServices().api} />;
}

function ActivatePage(): ReactElement {
  const navigate = useNavigate();
  return <Activate api={useServices().api} onSignedIn={() => void navigate({ to: '/' })} />;
}

/** Where to go after signing in: `?next=` when it is a path of this site (never another site), else home. */
function nextPath(): string {
  const next = new URLSearchParams(window.location.search).get('next') ?? '';
  return next.startsWith('/') && !next.startsWith('//') && !next.startsWith('/\\') ? next : '/';
}

function LoginPage(): ReactElement {
  const navigate = useNavigate();
  return (
    <Login
      api={useServices().api}
      onSignedIn={() => {
        const next = nextPath();
        // A page outside the router's own paths with its query (the OAuth consent) loads as an address.
        if (next.startsWith('/oauth/')) window.location.assign(next);
        else void navigate({ to: next });
      }}
    />
  );
}

function ConsentPage(): ReactElement {
  return <Consent api={useServices().api} />;
}

// ------------------------------------------------------------------------------------------------- router

const rootRoute = createRootRoute({ component: Outlet });
const loginRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/login',
  component: LoginPage,
});
const activateRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/activate',
  component: ActivatePage,
});
/** Password reset (RFC 0034 §2.4): asking for the link, and the page the link opens. */
const forgotRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/forgot',
  component: ForgotPage,
});
const resetRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/reset',
  component: ResetPage,
});
/** The OAuth consent page (RFC 0017 §5.2): outside the shell, like sign-in. */
const consentRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/oauth/authorize',
  component: ConsentPage,
});
const shellRoute = createRoute({ getParentRoute: () => rootRoute, id: 'shell', component: Shell });
const indexRoute = createRoute({
  getParentRoute: () => shellRoute,
  path: '/',
  component: Home,
});
const appRoute = createRoute({
  getParentRoute: () => shellRoute,
  path: '/$app',
  component: AppHome,
});
const actionRoute = createRoute({
  getParentRoute: () => shellRoute,
  path: '/$app/a/$action',
  component: ActionPage,
  validateSearch: (raw: Record<string, unknown>): ActionSearch => ({
    ...(typeof raw['view'] === 'string' ? { view: raw['view'] } : {}),
    ...(typeof raw['q'] === 'string' ? { q: raw['q'] } : {}),
    ...(Number.isSafeInteger(Number(raw['peek'])) && Number(raw['peek']) > 0
      ? { peek: Number(raw['peek']) }
      : {}),
  }),
});
const recordRoute = createRoute({
  getParentRoute: () => shellRoute,
  path: '/$app/a/$action/$id',
  component: RecordPage,
});
const openRoute = createRoute({
  getParentRoute: () => shellRoute,
  path: '/open/$model/$id',
  component: OpenRecordPage,
});
const openModelRoute = createRoute({
  getParentRoute: () => shellRoute,
  path: '/open/$model',
  component: OpenModelPage,
});
/** A personal page from the user menu (`registry.registerUserPage`), outside any app. */
function UserPage(): ReactElement {
  const { page } = useParams({ strict: false }) as { page: string };
  const { api, registry } = useServices();
  const { t } = useTranslation();
  const entry = registry.userPages().find((p) => p.name === page);
  if (entry === undefined) return <p className="p-4 text-sm">{t('notFound')}</p>;
  const Page = entry.component;
  return <Page api={api} label={t(entry.label)} />;
}
const userPageRoute = createRoute({
  getParentRoute: () => shellRoute,
  path: '/me/$page',
  component: UserPage,
});
const routeTree = rootRoute.addChildren([
  loginRoute,
  activateRoute,
  forgotRoute,
  resetRoute,
  consentRoute,
  shellRoute.addChildren([
    indexRoute,
    openRoute,
    openModelRoute,
    userPageRoute,
    appRoute,
    actionRoute,
    recordRoute,
  ]),
]);

const LANG_KEY = 'kosh.lang';

function initialLanguage(): string {
  try {
    const stored = localStorage.getItem(LANG_KEY);
    if (stored !== null) return stored;
  } catch {
    // storage unavailable
  }
  const browser = typeof navigator === 'undefined' ? 'en' : navigator.language;
  return browser.startsWith('bn') ? 'bn_BD' : browser.startsWith('ar') ? 'ar' : 'en_US';
}

export interface KoshAppProps {
  readonly api: KoshApi;
  readonly registry: Registry;
  /** Module messages by namespace and language (`{ reporting: { en: {...}, bn: {...} } }`). */
  readonly messages?: Readonly<Record<string, Readonly<Record<string, object>>>>;
  /** Loading screen while translations initialize. */
  readonly fallback?: ReactNode;
}

/** The whole app: providers, translations, router. */
export function KoshApp({ api, registry, messages, fallback = null }: KoshAppProps): ReactElement {
  const queryClient = useMemo(
    () =>
      new QueryClient({
        defaultOptions: {
          queries: {
            staleTime: 15_000,
            gcTime: OFFLINE_MAX_AGE_MS, // kept on the device that long (offline/persist.ts)
            retry: (count, error) =>
              !(error instanceof ApiError && error.status < 500) && count < 2,
          },
          // A save while offline fails at once (NetworkError) and the form keeps it on the device, rather than
          // hanging until the network is back.
          mutations: { networkMode: 'always' },
        },
      }),
    [],
  );
  const persister = useMemo(() => createOfflinePersister(), []);
  // TanStack Query starts "online" and follows the browser's events; a page opened while offline must know it.
  useEffect(() => {
    if (typeof navigator !== 'undefined' && navigator.onLine === false)
      onlineManager.setOnline(false);
    registerServiceWorker(); // the shell offline and web push, from the first visit (the login page too)
  }, []);
  const offline = useMemo(
    () => (persister === undefined ? undefined : new OfflineQueue(api)),
    [persister, api],
  );
  const [lang, setLangState] = useState(initialLanguage);
  const [startLang] = useState(lang); // the instance is created once; later changes go through changeLanguage
  const [instance, setInstance] = useState<i18n | null>(null);
  useEffect(() => {
    let alive = true;
    void createI18n(startLang).then((created) => {
      for (const [namespace, bundles] of Object.entries(messages ?? {}))
        addMessages(created, namespace, bundles);
      if (alive) setInstance(created);
    });
    return () => {
      alive = false;
    };
  }, [startLang, messages]);
  const router = useMemo(
    () => createRouter({ routeTree, defaultPreload: 'intent', defaultErrorComponent: RouteError }),
    [],
  );
  // Live updates and presence: one connection per tab, for as long as the app lives.
  const realtime = useMemo(
    () => (typeof WebSocket === 'undefined' ? undefined : createRealtimeClient()),
    [],
  );
  useEffect(() => () => realtime?.close(), [realtime]);
  api.setLanguage(lang);
  if (instance === null) return <>{fallback}</>;
  const services: Services = {
    api,
    registry,
    ...(realtime === undefined ? {} : { realtime }),
    ...(offline === undefined ? {} : { offline }),
    ...(persister === undefined ? {} : { persister }),
    i18n: instance,
    lang,
    setLang(next) {
      try {
        localStorage.setItem(LANG_KEY, next);
      } catch {
        // storage unavailable
      }
      api.setLanguage(next);
      setLangState(next);
      void instance.changeLanguage(next.replace('_', '-'));
      void queryClient.invalidateQueries(); // labels and messages come translated from the server
    },
  };
  const inner = (
    <I18nextProvider i18n={instance}>
      <ServicesContext.Provider value={services}>
        <Direction.Provider dir={directionOf(lang)}>
          <RouterProvider router={router} />
        </Direction.Provider>
      </ServicesContext.Provider>
    </I18nextProvider>
  );
  // The query cache lives on the device (IndexedDB): recently opened screens show offline.
  return persister === undefined ? (
    <QueryClientProvider client={queryClient}>{inner}</QueryClientProvider>
  ) : (
    <PersistQueryClientProvider
      client={queryClient}
      persistOptions={offlinePersistOptions(persister)}
      onSuccess={() => void queryClient.invalidateQueries()} // restored data is a previous visit's: refresh
    >
      {inner}
    </PersistQueryClientProvider>
  );
}
