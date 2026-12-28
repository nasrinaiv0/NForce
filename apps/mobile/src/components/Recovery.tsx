import { useState } from 'react';
import { changeRecoveredPassword } from '@/data/recovery';
import { supabase } from '@/data/supabase';
import { useI18n } from '@/i18n';
import { backendStore, useBackend } from '@/state/backend';
import { AuthField, AuthLayout } from './AuthLayout';
import { Button } from './Button';
import { Text } from './Text';

export function Recovery() {
  const { t } = useI18n();
  const user = useBackend((s) => s.recovery);
  const [password, setPassword] = useState('');
  const [confirm, setConfirm] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(false);
  const [saved, setSaved] = useState(false);
  const active = !!user && user !== 'expired' && user !== 'checking';
  const finish = async (save: boolean) => {
    if (busy) return;
    setBusy(true);
    setError(false);
    try {
      if (active) {
        const auth = supabase().auth;
        if (save && !saved) {
          await changeRecoveredPassword(auth, user, password, confirm);
          setSaved(true);
          setPassword('');
          setConfirm('');
        }
        const { error } = await auth.signOut({ scope: 'local' });
        if (error) throw error;
      }
      backendStore.set({ recovery: undefined });
    } catch {
      setError(true);
    } finally {
      setBusy(false);
    }
  };
  return (
    <AuthLayout
      title={t('auth.recover')}
      subtitle={user === 'expired' ? t('auth.expired') : active ? t('auth.passwordHint') : undefined}
    >
      {active && !saved && (
        <>
          <AuthField
            label={t('auth.password')}
            value={password}
            secureTextEntry
            autoComplete="new-password"
            onChangeText={setPassword}
          />
          <AuthField
            label={t('auth.confirmPassword')}
            value={confirm}
            secureTextEntry
            autoComplete="new-password"
            onChangeText={setConfirm}
          />
          <Button
            title={t('auth.savePassword')}
            disabled={busy || password.length < 8 || password !== confirm}
            loading={busy}
            onPress={() => void finish(true)}
          />
        </>
      )}
      {error && (
        <Text accessibilityRole="alert" color="danger">
          {t('common.errorBody')}
        </Text>
      )}
      {user !== 'checking' && (
        <Button
          title={t(active && !saved ? 'common.cancel' : 'auth.signIn')}
          variant="plain"
          disabled={busy}
          onPress={() => void finish(false)}
        />
      )}
    </AuthLayout>
  );
}
