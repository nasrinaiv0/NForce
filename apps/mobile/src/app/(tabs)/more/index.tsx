import {localized} from '@/i18n/copy';
import { hasTeamTab } from '@/data/workforce';
import type { ModuleId } from '@nforce/core';
import { router, type Href } from 'expo-router';
import { View } from 'react-native';

import { Avatar, Pill } from '@/components/Display';
import type { IconName } from '@/components/Icon';
import { ErrorState, LoadingBlock, Screen } from '@/components/Screen';
import { Card, ListRow, ListSection } from '@/components/Surface';
import { Text } from '@/components/Text';
import { personalNavigation } from '@/data/personalNavigation';
import { useNotifications, useSession } from '@/data/queries';
import { usePendingCount } from '@/data/workforceQueries';
import { useResponsive } from '@/hooks/useResponsive';
import { useI18n } from '@/i18n';

export default function MoreScreen() {
  const { t, locale } = useI18n();
  const { data: s, isError, refetch } = useSession();
  const { isDesktop } = useResponsive();
  const labels = personalNavigation[locale];
  const pending = usePendingCount(s?.modules.includes('approvals') === true);
  const unread = useNotifications().data?.filter((n) => !n.read).length ?? 0;
  if (isError)
    return (
      <Screen>
        <ErrorState onRetry={() => void refetch()} />
      </Screen>
    );
  if (!s)
    return (
      <Screen>
        <LoadingBlock rows={3} height={76} />
      </Screen>
    );
  const rows = (ids: ModuleId[]) => {
    const items = ids.filter((id) => s.modules.includes(id));
    return items.map((id) => (
      <ListRow
        key={id}
        title={t(`module.${id}`)}
        icon={id as IconName}
        onPress={() => router.push(('/more/' + id) as Href)}
        trailing={id === 'approvals' && pending > 0 ? <Pill label={String(pending)} tone="primary" /> : undefined}
      />
    ));
  };
  return (
    <Screen maxWidth={1040}>
      <Card style={{ flexDirection: 'row', alignItems: 'center', gap: 16 }}>
        <Avatar initials={s.user.initials} hue={s.user.hue} size={44} />
        <View style={{ flex: 1, gap: 3 }}>
          <Text variant="headline">{s.user.name}</Text>
          <Text variant="footnote" color="textSecondary">
            {t(`role.${s.role}`)} · {s.organization.name}
          </Text>
        </View>
      </Card>
      <View style={{ flexDirection: isDesktop ? 'row' : 'column', gap: 20 }}>
        <View style={{ flex: isDesktop ? 1 : undefined, gap: 20 }}>
          <ListSection title={t('desk.time')}>
            {rows(['approvals', 'timesheets', 'timeoff', 'attendance', 'team'])}
            <ListRow title={t('desk.planner')} icon="calendarCheck" onPress={() => router.push('/more/planner' as Href)} last />
          </ListSection>
          <ListSection title={t('module.payroll')}>
            <ListRow title={t('desk.audits')} icon="calendarCheck" onPress={() => router.push('/more/payroll-audits' as Href)} />
            <ListRow title={t('module.payroll')} icon="payroll" onPress={() => router.push('/more/payroll')} last />
          </ListSection>
        </View>
        <View style={{ flex: isDesktop ? 1 : undefined, gap: 20 }}>
          <ListSection title={t('desk.organization')}>
            {rows(['people', 'reports', 'crm', 'admin'])}
            <ListRow title={localized(locale)('Performance','Desempeño','Pagganap')} icon="reports" onPress={()=>router.push('/more/performance' as Href)} />
            <ListRow
              title={t(s.role === 'owner' || s.role === 'hr' ? 'desk.hr' : 'desk.hrPersonal')}
              icon="people"
              onPress={() => router.push('/more/people-ops' as Href)}
              last={!s.capabilities.manageSettings}
            />
            {s.capabilities.manageSettings && (
              <ListRow title={t('org.title')} icon="settings" onPress={() => router.push('/more/organization' as Href)} last />
            )}
          </ListSection>
          <ListSection title={t('desk.personal')}>
            {hasTeamTab(s.role) && !isDesktop && (
              <ListRow title={t('tabs.work')} icon="work" onPress={() => router.push('/more/work' as Href)} />
            )}
            <ListRow title={labels.profile} icon="person" onPress={() => router.push('/more/my-profile' as Href)} />
            <ListRow
              title={t('notify.title')}
              icon="bell"
              onPress={() => router.push('/more/notifications')}
              trailing={unread > 0 ? <Pill label={String(unread)} tone="primary" /> : undefined}
            />
            <ListRow title={t('desk.security')} icon="shield" onPress={() => router.push('/more/security' as Href)} />
            <ListRow title={labels.settings} icon="settings" onPress={() => router.push('/more/settings' as Href)} last />
          </ListSection>
        </View>
      </View>
    </Screen>
  );
}
