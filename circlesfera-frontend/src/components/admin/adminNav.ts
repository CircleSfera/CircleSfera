import {
  Activity,
  BadgeCheck,
  BookOpen,
  Bot,
  Briefcase,
  ClipboardCheck,
  Clock,
  CreditCard,
  DollarSign,
  Flag,
  FlaskConical,
  FolderTree,
  GalleryVerticalEnd,
  Gavel,
  Hash,
  ImageIcon,
  LayoutDashboard,
  LifeBuoy,
  Link2Off,
  type LucideIcon,
  Mail,
  Megaphone,
  MessageCircle,
  Music,
  Radio,
  Scale,
  ScrollText,
  Server,
  Settings,
  Shield,
  ShieldAlert,
  ShieldCheck,
  Undo2,
  Users,
} from 'lucide-react';
import {
  adminPanelOrigin,
  backofficeOrigin,
  isBackofficeHost,
} from '../../utils/adminPanel';

export type AdminTab =
  | 'overview'
  | 'analytics'
  | 'reports'
  | 'illegal-notices'
  | 'company-verifications'
  | 'users'
  | 'posts'
  | 'comments'
  | 'hashtags'
  | 'link-domains'
  | 'audit'
  | 'stories'
  | 'audio'
  | 'whitelist'
  | 'verification'
  | 'monetization'
  | 'promotions'
  | 'creatives'
  | 'moderation'
  | 'firewall'
  | 'newsletter'
  | 'experiments'
  | 'system-health'
  | 'operations'
  | 'appeals'
  | 'spam-review'
  | 'support'
  | 'help-centre'
  | 'plans'
  | 'subscriptions'
  | 'disputes'
  | 'refunds'
  | 'roles'
  | 'trust'
  | 'live'
  | 'settings'
  | 'review-compliance'
  | 'review-business';

export interface AdminNavItem {
  id: AdminTab;
  labelKey: string;
  icon: LucideIcon;
  badge?: string;
}

export interface AdminNavGroup {
  labelKey: string;
  icon: LucideIcon;
  items: AdminNavItem[];
}

// Permission required per section. The home of the Backoffice has none of
// its own: see canOpenTab.
export const ADMIN_TAB_PERMISSIONS: Record<
  Exclude<AdminTab, 'overview'>,
  string
> = {
  analytics: 'users.read',
  monetization: 'payments',
  promotions: 'content',
  // The ads of paid campaigns.
  creatives: 'content',
  verification: 'users.read',
  whitelist: 'users.write',
  newsletter: 'system',
  users: 'users.read',
  moderation: 'moderation',
  firewall: 'moderation',
  posts: 'content',
  stories: 'content',
  live: 'live',
  comments: 'content',
  hashtags: 'content',
  'link-domains': 'content',
  audio: 'content',
  'system-health': 'system',
  // The server's resources and the reports that were manual workflows.
  operations: 'system',
  settings: 'system',
  trust: 'reports',
  experiments: 'experiments',
  reports: 'reports',
  'illegal-notices': 'reports',
  // It shows companies' documents: super, platform and support roles.
  'company-verifications': 'company_verification',
  audit: 'audit',
  roles: 'admins.manage',
  appeals: 'appeals',
  'spam-review': 'users.read',
  support: 'support',
  // Writing the help centre is for who leads support.
  'help-centre': 'support.manage',
  plans: 'plans',
  subscriptions: 'payments',
  disputes: 'payments',
  refunds: 'payments',
  // The review area, read only: how the rules are enforced in the Admin
  // Panel, what is sold and who sells it in the Backoffice.
  'review-compliance': 'review',
  'review-business': 'review',
};

export const ADMIN_NAV_GROUPS: AdminNavGroup[] = [
  {
    labelKey: 'admin.nav.dashboard',
    icon: LayoutDashboard,
    items: [
      {
        id: 'trust',
        labelKey: 'admin.nav.trust',
        icon: Shield,
      },
      {
        id: 'analytics',
        labelKey: 'admin.nav.analytics',
        icon: LayoutDashboard,
      },
      {
        id: 'monetization',
        labelKey: 'admin.nav.monetization',
        icon: DollarSign,
      },
      {
        id: 'promotions',
        labelKey: 'admin.nav.promotions',
        icon: Megaphone,
      },
      {
        id: 'creatives',
        labelKey: 'admin.nav.creatives',
        icon: GalleryVerticalEnd,
      },
      {
        id: 'verification',
        labelKey: 'admin.nav.verification',
        icon: ShieldCheck,
      },
      {
        id: 'whitelist',
        labelKey: 'admin.nav.whitelist',
        icon: ShieldAlert,
      },
      {
        id: 'newsletter',
        labelKey: 'admin.nav.newsletter',
        icon: Mail,
      },
    ],
  },
  {
    labelKey: 'admin.nav.moderation',
    icon: ShieldAlert,
    items: [
      {
        id: 'users',
        labelKey: 'admin.nav.users',
        icon: Users,
      },
      {
        id: 'reports',
        labelKey: 'admin.nav.reports',
        icon: Flag,
      },
      {
        id: 'illegal-notices',
        labelKey: 'admin.nav.illegal_notices',
        icon: Gavel,
      },
      {
        id: 'appeals',
        labelKey: 'admin.nav.appeals',
        icon: Scale,
      },
      {
        id: 'spam-review',
        labelKey: 'admin.nav.spam_review',
        icon: Bot,
      },
      {
        id: 'moderation',
        labelKey: 'admin.nav.ai_queue',
        icon: ShieldAlert,
      },
      {
        id: 'firewall',
        labelKey: 'admin.nav.firewall',
        icon: ShieldCheck,
      },
      {
        id: 'posts',
        labelKey: 'admin.nav.posts',
        icon: ImageIcon,
      },
      {
        id: 'stories',
        labelKey: 'admin.nav.stories',
        icon: Clock,
      },
      {
        id: 'live',
        labelKey: 'admin.nav.live',
        icon: Radio,
      },
      {
        id: 'comments',
        labelKey: 'admin.nav.comments',
        icon: MessageCircle,
      },
    ],
  },
  {
    labelKey: 'admin.nav.content',
    icon: FolderTree,
    items: [
      {
        id: 'hashtags',
        labelKey: 'admin.nav.hashtags',
        icon: Hash,
      },
      {
        id: 'link-domains',
        labelKey: 'admin.nav.link_domains',
        icon: Link2Off,
      },
      {
        id: 'audio',
        labelKey: 'admin.nav.audio',
        icon: Music,
      },
    ],
  },
  {
    labelKey: 'admin.nav.system',
    icon: Settings,
    items: [
      {
        id: 'system-health',
        labelKey: 'admin.nav.system_health',
        icon: Activity,
      },
      {
        id: 'settings',
        labelKey: 'admin.nav.settings',
        icon: Settings,
      },
      {
        id: 'roles',
        labelKey: 'admin.nav.operators',
        icon: ShieldAlert,
      },
      {
        id: 'experiments',
        labelKey: 'admin.nav.experiments',
        icon: FlaskConical,
      },
      {
        id: 'audit',
        labelKey: 'admin.nav.audit',
        icon: ScrollText,
      },
      {
        id: 'overview',
        labelKey: 'backoffice.nav.overview',
        icon: LayoutDashboard,
      },
      {
        id: 'support',
        labelKey: 'admin.nav.support',
        icon: LifeBuoy,
      },
      {
        id: 'help-centre',
        labelKey: 'admin.nav.help_centre',
        icon: BookOpen,
      },
      {
        id: 'plans',
        labelKey: 'admin.nav.plans',
        icon: BadgeCheck,
      },
      {
        id: 'company-verifications',
        labelKey: 'admin.nav.company_verifications',
        icon: Briefcase,
      },
      {
        id: 'subscriptions',
        labelKey: 'admin.nav.subscriptions',
        icon: CreditCard,
      },
      {
        id: 'disputes',
        labelKey: 'admin.nav.disputes',
        icon: ShieldAlert,
      },
      {
        id: 'refunds',
        labelKey: 'admin.nav.refunds',
        icon: Undo2,
      },
      {
        id: 'operations',
        labelKey: 'backoffice.nav.operations',
        icon: Server,
      },
    ],
  },
  {
    labelKey: 'admin.nav.review',
    icon: ClipboardCheck,
    items: [
      {
        id: 'review-compliance',
        labelKey: 'admin.nav.review_compliance',
        icon: ClipboardCheck,
      },
      {
        id: 'review-business',
        labelKey: 'admin.nav.review_business',
        icon: ClipboardCheck,
      },
    ],
  },
];

// The two staff sites. The sections that run the business live in the
// Backoffice; the ones that protect the community and run the platform live
// in the Admin Panel. A section lives in one site only.
export type StaffSite = 'admin' | 'backoffice';

const BACKOFFICE_TABS: readonly AdminTab[] = [
  'overview',
  'support',
  'help-centre',
  'plans',
  'company-verifications',
  'subscriptions',
  'disputes',
  'refunds',
  'promotions',
  'creatives',
  'monetization',
  'newsletter',
  'review-business',
  'operations',
];

// The Backoffice sections that run the platform, not the business: a group
// of their own in its navigation.
const PLATFORM_TABS: readonly AdminTab[] = ['operations'];

// A Backoffice section that is not the business itself: who opens only it
// does not open the home of the Backoffice, which shows the business.
const NOT_BUSINESS_TABS: readonly AdminTab[] = [
  'review-business',
  ...PLATFORM_TABS,
];

export function tabSite(tab: AdminTab): StaffSite {
  return BACKOFFICE_TABS.includes(tab) ? 'backoffice' : 'admin';
}

// Whether the operator can open a section. The home of the Backoffice opens
// for anyone who can open at least one of its sections.
export function canOpenTab(
  hasPermission: (key: string) => boolean,
  tab: AdminTab,
): boolean {
  if (tab === 'overview') {
    return BACKOFFICE_TABS.some(
      (other) =>
        other !== 'overview' &&
        !NOT_BUSINESS_TABS.includes(other) &&
        hasPermission(ADMIN_TAB_PERMISSIONS[other]),
    );
  }
  return hasPermission(ADMIN_TAB_PERMISSIONS[tab]);
}

export function currentStaffSite(): StaffSite {
  return isBackofficeHost() ? 'backoffice' : 'admin';
}

// The navigation of one site: the Admin Panel keeps its groups without the
// sections that moved; the Backoffice shows the business as one group and
// the platform as another.
export function navGroupsFor(site: StaffSite): AdminNavGroup[] {
  if (site === 'backoffice') {
    const itemsOf = (tabs: readonly AdminTab[]) =>
      tabs
        .map((tab) =>
          ADMIN_NAV_GROUPS.flatMap((group) => group.items).find(
            (item) => item.id === tab,
          ),
        )
        .filter((item): item is AdminNavItem => !!item);
    return [
      {
        labelKey: 'backoffice.nav.business',
        icon: Briefcase,
        items: itemsOf(
          BACKOFFICE_TABS.filter((tab) => !PLATFORM_TABS.includes(tab)),
        ),
      },
      {
        labelKey: 'backoffice.nav.platform',
        icon: Server,
        items: itemsOf(PLATFORM_TABS),
      },
    ];
  }
  return ADMIN_NAV_GROUPS.map((group) => ({
    ...group,
    items: group.items.filter((item) => tabSite(item.id) === 'admin'),
  })).filter((group) => group.items.length > 0);
}

export function navItemsFor(site: StaffSite): AdminNavItem[] {
  return navGroupsFor(site).flatMap((group) => group.items);
}

// Where a section is opened from the current site: its path when it lives
// here, its full address in the other site when it does not.
export function staffTabHref(tab: AdminTab, query = ''): string {
  const site = tabSite(tab);
  if (site === currentStaffSite()) return adminTabPath(tab, query);
  const origin =
    site === 'backoffice' ? backofficeOrigin() : adminPanelOrigin();
  return `${origin}${adminTabPath(tab, query)}`;
}

export const ADMIN_NAV_ITEMS: AdminNavItem[] = ADMIN_NAV_GROUPS.flatMap(
  (g) => g.items,
);

export function findAdminNavItem(tab: AdminTab): AdminNavItem | undefined {
  return ADMIN_NAV_ITEMS.find((i) => i.id === tab);
}

export const ADMIN_TAB_IDS: AdminTab[] = ADMIN_NAV_ITEMS.map((i) => i.id);

export function isAdminTab(tab: string | undefined): tab is AdminTab {
  return !!tab && (ADMIN_TAB_IDS as string[]).includes(tab);
}

// SPA path for a tab on the Admin Panel host (no /admin prefix).
export function adminTabPath(tab: AdminTab, query = ''): string {
  return `/${tab}${query}`;
}

// Post-login / index home: Trust when permitted, else first nav tab the
// Operator can open, else analytics.
export function getAdminHomeTab(
  hasPermission: (key: string) => boolean,
  site: StaffSite = currentStaffSite(),
): AdminTab {
  if (site === 'admin' && hasPermission(ADMIN_TAB_PERMISSIONS.trust)) {
    return 'trust';
  }
  for (const item of navItemsFor(site)) {
    if (canOpenTab(hasPermission, item.id)) {
      return item.id;
    }
  }
  return site === 'backoffice' ? 'overview' : 'analytics';
}

// Whether the operator can open any section of a site.
export function canOpenSite(
  hasPermission: (key: string) => boolean,
  site: StaffSite,
): boolean {
  return navItemsFor(site).some((item) => canOpenTab(hasPermission, item.id));
}
