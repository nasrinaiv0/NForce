import { useMutation, useQuery } from '@tanstack/react-query';
import { View } from 'react-native';

import { employeeInvitations, type IncomingInvitation, type PendingInvitation } from '@/data/employeeInvitations';
import { liveConfigured, supabase } from '@/data/supabase';
import { useI18n } from '@/i18n';
import { activeWorkspace, backendStore, isLive, reloadWorkspaces, useBackend } from '@/state/backend';
import { setPreference, usePreference } from '@/state/preferences';

import { Button } from './Button';
import { Card } from './Surface';
import { Text } from './Text';

type Offer = IncomingInvitation | PendingInvitation;

export function Invitations({ org }: { org?: string }) {
  const { t, locale } = useI18n();
  const user = useBackend((s) => s.userId);
  const enabled = usePreference('backend') === 'live' && liveConfigured && !!user;
  const current = () => isLive() && backendStore.get().userId === user && (!org || activeWorkspace()?.organizationId === org);
  const offers = useQuery<Offer[]>({
    queryKey: ['nforce', 'invites', user, org],
    enabled,
    retry: false,
    gcTime: 0,
    refetchInterval: 60000,
    queryFn: async () => {
      if (!current()) return [];
      const api = employeeInvitations(supabase());
      return org ? api.pending(org) : api.mine();
    },
  });
  const action = useMutation({
    mutationFn: async (offer: Offer) => {
      if (!current()) return;
      const api = employeeInvitations(supabase());
      if ('token' in offer) {
        const joined = await api.accept(offer.token);
        if (!current()) return;
        setPreference('workspaceId', joined);
        await reloadWorkspaces();
      } else if (org) await api.revoke(org, offer.id);
      if (current()) await offers.refetch();
    },
    gcTime: 0,
  });
  if (!enabled || (!offers.isError && !offers.data?.length)) return null;
  return (
    <Card style={{ gap: 12 }}>
      <Text variant="headline">{t(org ? 'people.invites.pending' : 'people.invites.incoming')}</Text>
      {(offers.isError || action.isError) && (
        <Text accessibilityRole="alert" color="danger">
          {t('people.invites.failed')}
        </Text>
      )}
      {!offers.isError &&
        offers.data?.map((o) => (
          <View key={'token' in o ? o.token : o.id} style={{ gap: 6 }}>
            <Text variant="subhead" weight="600">
              {'token' in o ? o.organizationName : o.email}
            </Text>
            <Text variant="footnote">
              {o.title} · {t(`role.${o.role}`)} · {t('people.invites.expires')} {new Date(o.expiresAt).toLocaleDateString(locale)}
            </Text>
            <Button
              variant="tonal"
              size="small"
              title={t(org ? 'people.invites.revoke' : 'people.invites.accept')}
              disabled={action.isPending}
              onPress={() => action.mutate(o)}
            />
          </View>
        ))}
    </Card>
  );
}
