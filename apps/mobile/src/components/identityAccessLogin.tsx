import { useEffect, useState } from 'react';
import { Linking, Platform, View } from 'react-native';

import { identityDomain, type IdentityBrand, type IdentityLogin } from '@/data/identityAccess';
import { discoverIdentityLogin, startIdentitySSO } from '@/data/identityAccessLive';
import { colors } from '@/data/organization';
import { liveConfigured, supabase } from '@/data/supabase';
import { useI18n } from '@/i18n';
import { identityText } from '@/i18n/identityAccess';
import { isLive } from '@/state/backend';

import { Button } from './Button';
import { Icon } from './Icon';
import { Text } from './Text';

export function IdentityBrandMark({ brand, domain }: { brand: IdentityBrand; domain: string }) {
  return (
    <View
      style={{
        backgroundColor: colors[brand.color],
        borderRadius: 12,
        padding: 16,
        flexDirection: 'row',
        alignItems: 'center',
        gap: 12,
      }}
    >
      <Icon name="shield" color="#FFFFFF" size={25} />
      <View style={{ flex: 1, gap: 3 }}>
        <Text variant="headline" style={{ color: '#FFFFFF' }}>
          {brand.name}
        </Text>
        <Text variant="footnote" style={{ color: '#FFFFFF' }}>
          {domain}
        </Text>
      </View>
    </View>
  );
}

type Discovery = { domain: string; login: IdentityLogin | null; failed?: boolean; current: () => boolean };

/** No query-string tenant hints or user-supplied redirect destinations. */
export function IdentityAccessLogin({
  email,
  busy,
  run,
}: {
  email: string;
  busy: boolean;
  run: (work: () => Promise<void>) => Promise<void>;
}) {
  const i = useI18n();
  const c = identityText(i.locale);
  const web = Platform.OS === 'web';
  const location = web && typeof window !== 'undefined' ? window.location : undefined;
  const host = location?.protocol === 'https:' ? identityDomain(location.hostname) : undefined;
  const domain = email.trim() ? (email.includes('@') ? identityDomain(email) : undefined) : host;
  const [lookup, setLookup] = useState<Discovery>();
  const [attempt, retry] = useState(0);
  useEffect(() => {
    if (!domain || !liveConfigured || !isLive()) return;
    let active = true;
    const current = () => active && isLive();
    const timer = setTimeout(
      () => {
        if (!current()) return;
        void discoverIdentityLogin(supabase(), domain).then(
          (login) => {
            if (current()) setLookup({ domain, login, current });
          },
          () => {
            if (current()) setLookup({ domain, login: null, failed: true, current });
          },
        );
      },
      domain === host ? 0 : 500,
    );
    return () => {
      active = false;
      clearTimeout(timer);
    };
  }, [domain, host, attempt]);
  const result = lookup && lookup.domain === domain && lookup.current() ? lookup : undefined;
  const login = result?.login;
  if (result?.failed)
    return (
      <View style={{ gap: 6 }}>
        <Text color="textSecondary" variant="footnote" accessibilityRole="alert">
          {c('domainError')}
        </Text>
        <Button title={i.t('common.retry')} variant="plain" size="small" disabled={busy} onPress={() => retry((n) => n + 1)} />
      </View>
    );
  if (!login || !result)
    return !email.trim() ? (
      <Text variant="footnote" color="textSecondary">
        {c('loginHint')}
      </Text>
    ) : null;
  const begin = async () => {
    const url = await startIdentitySSO(supabase(), login, web ? (location?.origin ?? '') : 'native', result.current);
    if (!result.current()) return;
    if (web) location?.assign(url);
    else await Linking.openURL(url);
  };
  return (
    <View style={{ gap: 10 }}>
      {login.brand && <IdentityBrandMark brand={login.brand} domain={login.domain} />}
      {login.sso?.required && (
        <Text variant="footnote" color="textSecondary">
          {c('ssoOnly')}
        </Text>
      )}
      {login.sso && <Button title={c('login')} icon="login" disabled={busy} onPress={() => void run(begin)} variant="tonal" />}
    </View>
  );
}
