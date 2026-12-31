import { WorkspaceSearch } from './WorkspaceSearch';
import { colors } from '@/data/organization';
import { hasTeamTab } from '@/data/workforce';
import { router, usePathname, type Href } from 'expo-router';
import { Image, ScrollView, StyleSheet, View, Platform, useWindowDimensions } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { useNotifications, useSession } from '@/data/queries';
import { usePendingCount } from '@/data/workforceQueries';
import { useResponsive } from '@/hooks/useResponsive';
import { useI18n, type MessageKey } from '@/i18n';
import { setPreference, usePreference } from '@/state/preferences';
import { Avatar } from './Display';
import { Icon, type IconName } from './Icon';
import { Text } from './Text';
import { Touchable } from './Touchable';

interface Link {
  path: string;
  label: MessageKey;
  icon: IconName;
  count?: number;
}

/** Keep frequently used destinations visible. The full role-aware directory is under More. */
export function Sidebar() {
  const { t } = useI18n();
  const { windowClass } = useResponsive();
  const insets = useSafeAreaInsets();
  const pathname = usePathname();
  const { height } = useWindowDimensions();
  const short = Platform.OS === 'web' && height < 900;
  const dense = Platform.OS === 'web' && height < 1150;
  const compact = windowClass === 'medium';
  const rail = usePreference('sidebar') === 'rail' || compact;
  const demo = usePreference('backend') === 'demo';
  const { data: session } = useSession();
  const canApprove = session?.modules.includes('approvals') === true;
  const pending = usePendingCount(canApprove);
  const unread = useNotifications().data?.filter((n) => !n.read).length ?? 0;

  const identity = session?.identity;
  const main: Link[] = [
    { path: '/home', label: 'tabs.home', icon: 'home' },
    { path: '/work', label: 'tabs.work', icon: 'work' },
    { path: '/schedule', label: 'tabs.schedule', icon: 'schedule' },
  ];
  if (hasTeamTab(session?.role)) main.splice(1, 0, { path: '/my-team', label: 'desk.team', icon: 'team' });
  if (hasTeamTab(session?.role)) main.push({ path: '/more/planner', label: 'desk.planner', icon: 'calendarCheck' });
  if (session?.role === 'hr' || session?.role === 'owner')
    main.push({ path: '/more/people-ops', label: 'desk.hr', icon: 'people' });
  const time: Link[] = [
    { path: '/clock', label: 'tabs.clock', icon: 'clock' },
    { path: '/more/timesheets', label: 'module.timesheets', icon: 'timesheets' },
    { path: '/more/timeoff', label: 'module.timeoff', icon: 'timeoff' },
  ];
  const review: Link[] = [];
  if (canApprove) review.push({ path: '/more/approvals', label: 'module.approvals', icon: 'approvals', count: pending });
  review.push({ path: '/more/payroll-audits', label: 'desk.audits', icon: 'calendarCheck' });
  if (session?.modules.includes('payroll')) review.push({ path: '/more/payroll', label: 'module.payroll', icon: 'payroll' });

  // Reserve room for the brand, search, account and section labels. Keep
  // navigation scrollable for zoom, larger fonts and translated labels.
  const links = main.length + time.length + review.length + (session?.capabilities.manageSettings ? 3 : 2);
  const itemHeight = dense ? Math.max(32, Math.min(44, Math.floor((height - (short ? 282 : 355)) / links))) : 44;

  const secondary =
    pathname.startsWith('/more') &&
    ![
      '/more/organization',
      '/more/notifications',
      ...main.map((l) => l.path),
      ...time.map((l) => l.path),
      ...review.map((l) => l.path),
    ].includes(pathname);
  const renderItem = (l: Link) => {
    const selected =
      l.path === pathname || (l.path === '/my-team' && pathname.startsWith('/my-team/')) || (l.path === '/more' && secondary);
    const label = t(l.label);
    const color = selected ? '#FFFFFF' : '#C3D1DF';
    return (
      <Touchable
        key={l.path}
        onPress={() => router.navigate(l.path as Href)}
        feedback="highlight"
        accessibilityRole="link"
        accessibilityState={{ selected }}
        accessibilityLabel={l.count ? label + ', ' + l.count : label}
        style={[
          styles.item,
          dense && { minHeight: itemHeight, paddingVertical: 5 },
          rail && styles.rail,
          selected && styles.selected,
        ]}
      >
        <Icon name={l.icon} size={20} color={selected ? '#90EFDB' : color} weight={selected ? 'semibold' : 'regular'} />
        {!rail && (
          <Text variant="subhead" weight={selected ? '700' : '500'} style={{ flex: 1, color, fontSize: 14 }}>
            {label}
          </Text>
        )}
        {l.count ? (
          <View style={[styles.badge, rail && styles.badgeRail]}>
            <Text variant="caption" weight="700" style={{ color: '#0B3440', fontSize: 11 }}>
              {l.count}
            </Text>
          </View>
        ) : null}
      </Touchable>
    );
  };
  const section = (title: MessageKey, items: Link[]) => (
    <View style={{ gap: dense ? 0 : 3 }}>
      {!rail && !(short && height < 760) ? (
        <Text
          variant="caption"
          weight="700"
          style={[styles.section, dense && { paddingTop: short ? 2 : 6, paddingBottom: short ? 2 : 5 }]}
        >
          {t(title).toUpperCase()}
        </Text>
      ) : (
        <View style={[styles.rule, short && { marginBottom: 3 }]} />
      )}
      {items.map(renderItem)}
    </View>
  );
  return (
    <View
      role="navigation"
      style={[
        styles.root,
        {
          backgroundColor: colors[identity?.color ?? 'navy'],
          width: rail ? 76 : 236,
          gap: short ? 5 : dense ? 9 : 12,
          paddingTop: insets.top + (short ? 5 : 14),
          paddingBottom: insets.bottom + (short ? 5 : 12),
        },
      ]}
    >
      <View style={[styles.brand, short && { minHeight: 42 }, rail && styles.rail]}>
        {(!rail || compact) && (
          <View style={styles.mark}>
            <Image
              source={identity?.logo ? { uri: identity.logo } : require('../../assets/brand/logo.png')}
              style={styles.logo}
              resizeMode="contain"
              accessibilityLabel={identity?.logo ? identity.name : 'NForce'}
            />
          </View>
        )}
        {!rail && (
          <View style={{ flex: 1 }}>
            <Text variant="title2" weight="700" style={{ color: '#FCFFFF', letterSpacing: -0.8 }}>
              NForce
            </Text>
            <Text variant="caption" style={{ color: '#ADBFCE' }} numberOfLines={1}>
              {session?.organization.name}
            </Text>
          </View>
        )}
        {!compact && (
          <Touchable
            accessibilityLabel={t(rail ? 'customize.sidebar.expanded' : 'customize.sidebar.rail')}
            style={styles.collapse}
            hitSlop={6}
            onPress={() => setPreference('sidebar', rail ? 'expanded' : 'rail')}
          >
            <Icon name="sidebar" size={18} color="#B1C5D6" />
          </Touchable>
        )}
      </View>
      {session && (
        <WorkspaceSearch
          key={session.organization.id + '|' + session.user.id + '|' + session.role}
          session={session}
          rail={rail}
          pages={[
            ...main,
            ...time,
            ...review,
            ...(session.capabilities.manageSettings
              ? [{ path: '/more/organization', label: 'org.title' as const, icon: 'settings' as const }]
              : []),
            { path: '/more/notifications', label: 'notify.title', icon: 'bell' },
            { path: '/more', label: 'tabs.more', icon: 'more' },
          ]}
        />
      )}
      <ScrollView
        style={{ flex: 1 }}
        contentContainerStyle={{ paddingHorizontal: 12, paddingBottom: dense ? 3 : 16, gap: short ? 4 : dense ? 8 : 14 }}
      >
        {section('desk.workspace', main)}
        {section('desk.time', time)}
        {section('desk.review', review)}
      </ScrollView>
      <View style={{ paddingHorizontal: 12, gap: dense ? 0 : 3 }}>
        {session?.capabilities.manageSettings && renderItem({ path: '/more/organization', label: 'org.title', icon: 'settings' })}
        {renderItem({ path: '/more/notifications', label: 'notify.title', icon: 'bell', count: unread })}
        {renderItem({ path: '/more', label: 'tabs.more', icon: 'more' })}
      </View>
      {session && (
        <Touchable
          onPress={() => router.navigate('/more/settings' as Href)}
          feedback="highlight"
          accessibilityLabel={session.user.name + ', ' + t('more.preferences')}
          style={[styles.user, short && { paddingTop: 5, paddingBottom: 1 }, rail && styles.rail]}
        >
          <Avatar initials={session.user.initials} hue={session.user.hue} size={34} />
          {!rail && (
            <View style={{ flex: 1, gap: 2 }}>
              <Text variant="subhead" weight="600" numberOfLines={1} style={{ color: '#FFF' }}>
                {session.user.name}
              </Text>
              <Text variant="caption" style={{ color: '#AFC4D4' }}>
                {[t(`role.${session.role}`), demo ? t('desk.demo') : null].filter(Boolean).join(' · ')}
              </Text>
            </View>
          )}
          {!rail && <Icon name="settings" size={17} color="#B1C5D6" />}
        </Touchable>
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  root: { backgroundColor: '#102336', gap: 12 },
  brand: { minHeight: 54, flexDirection: 'row', alignItems: 'center', gap: 10, paddingHorizontal: 18 },
  mark: { height: 38, width: 38, borderRadius: 10, backgroundColor: '#F9FCFF', alignItems: 'center', justifyContent: 'center' },
  logo: { width: 31, height: 31 },
  collapse: { height: 36, width: 32, alignItems: 'center', justifyContent: 'center' },
  section: { color: '#90A9BC', letterSpacing: 1.35, paddingHorizontal: 13, paddingTop: 10, paddingBottom: 6, fontSize: 10 },
  rule: { height: 1, marginHorizontal: 6, marginBottom: 8, backgroundColor: '#294051' },
  item: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 13,
    minHeight: 44,
    borderRadius: 9,
    paddingVertical: 8,
    paddingHorizontal: 13,
  },
  selected: { backgroundColor: '#214655' },
  badge: {
    minWidth: 21,
    minHeight: 20,
    borderRadius: 6,
    paddingHorizontal: 6,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: '#8DE3CF',
  },
  badgeRail: { position: 'absolute', top: 0, right: 0 },
  user: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: 18,
    paddingTop: 16,
    paddingBottom: 4,
    gap: 10,
    borderTopColor: '#2A4255',
    borderTopWidth: 1,
  },
  rail: { justifyContent: 'center', paddingHorizontal: 0 },
});
