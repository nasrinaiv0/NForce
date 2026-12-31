import { useEffect, useRef, useState } from 'react';
import { AppState, View } from 'react-native';

import { IdentityError, type IdentityAdapter, type IdentityChallenge } from '@/data/identityAccess';
import { useI18n } from '@/i18n';
import { identityText, identityTime, type IdentityLabel } from '@/i18n/identityAccess';

import { AuthField } from './AuthLayout';
import { Button } from './Button';
import { DeskSelect } from './DeskChoices';
import { Text } from './Text';

export const identityFailure = (error: unknown) => (error instanceof IdentityError ? error.code : 'unavailable');

/** Sensitive fields belong to this form only, outside React Query and navigation state. */
export function IdentityAccessChallenge({
  api,
  enrolled,
  complete,
  onBusy,
}: {
  api: IdentityAdapter;
  enrolled: boolean;
  complete: () => Promise<void>;
  onBusy?: (busy: boolean) => void;
}) {
  const i = useI18n();
  const c = identityText(i.locale);
  const [challenge, setChallenge] = useState<IdentityChallenge>();
  const [selected, select] = useState('');
  const [show, reveal] = useState(false);
  const [code, enter] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<IdentityLabel>();
  const working = useRef(false);
  const mounted = useRef(false);
  const verified = useRef(false);
  const clear = () => {
    setChallenge(undefined);
    select('');
    enter('');
    reveal(false);
  };

  useEffect(() => {
    mounted.current = true;
    const subscription = AppState.addEventListener('change', (state) => {
      if (state !== 'active') {
        reveal(false);
        enter('');
      }
    });
    return () => {
      mounted.current = false;
      subscription.remove();
      if (!working.current && !verified.current) void api.cancel().catch(() => undefined);
    };
  }, [api]);

  const run = async (work: () => Promise<void>) => {
    if (working.current) return;
    working.current = true;
    setBusy(true);
    onBusy?.(true);
    setError(undefined);
    try {
      await work();
    } catch (e) {
      if (mounted.current) setError(identityFailure(e));
    } finally {
      working.current = false;
      if (mounted.current) {
        setBusy(false);
        onBusy?.(false);
      } else if (!verified.current) await api.cancel().catch(() => undefined);
    }
  };
  const start = () =>
    void run(async () => {
      const stage = await api.start();
      if (!mounted.current) return;
      select(stage.factors[0]?.id ?? '');
      setChallenge(stage);
    });
  const finish = () =>
    void run(async () => {
      enter('');
      reveal(false);
      await api.verify(selected, code);
      verified.current = true;
      clear();
      await complete();
    });

  useEffect(() => {
    if (!challenge) return;
    const timer = setTimeout(
      () => {
        if (working.current || !mounted.current) return;
        clear();
        setError('timeout');
        void api.cancel().catch(() => undefined);
      },
      5 * 60 * 1000,
    );
    return () => clearTimeout(timer);
  }, [api, challenge]);

  return (
    <View style={{ gap: 14 }}>
      {error && (
        <Text variant="footnote" color="danger" accessibilityRole="alert">
          {c(error)}
        </Text>
      )}
      {!challenge ? (
        <Button title={c(enrolled ? 'challenge' : 'setup')} icon="shield" loading={busy} onPress={start} />
      ) : (
        <>
          {challenge.kind === 'setup' && (
            <>
              <Text variant="subhead">{c('enterKey')}</Text>
              <Button
                variant="tonal"
                title={c(show ? 'conceal' : 'reveal')}
                icon={show ? 'eyeOff' : 'eye'}
                disabled={busy}
                onPress={() => reveal((v) => !v)}
              />
              {show && (
                <Text variant="headline" align="center" tabular>
                  {challenge.secret.match(/.{1,4}/g)?.join(' ')}
                </Text>
              )}
              <Text variant="footnote" color="textSecondary">
                {c('secret')}
              </Text>
            </>
          )}
          {challenge.kind === 'demo' && (
            <Text variant="subhead" weight="600" color="primary">
              {c('demoCode')}
            </Text>
          )}
          {challenge.factors.length > 1 && (
            <DeskSelect
              label={c('auth')}
              value={selected}
              onChange={(id) => {
                enter('');
                select(id);
              }}
              disabled={busy}
              options={challenge.factors.map((factor, index) => ({
                id: factor.id,
                label: c('auth') + ' ' + (index + 1),
                meta: factor.created ? identityTime(factor.created, i.tag) : undefined,
              }))}
            />
          )}
          <AuthField
            label={c('credential')}
            value={code}
            keyboardType="number-pad"
            maxLength={6}
            autoComplete="off"
            secureTextEntry
            autoCorrect={false}
            textContentType="none"
            importantForAutofill="no"
            editable={!busy}
            onChangeText={(v) => enter(v.replace(/[^0-9]/g, ''))}
            onSubmitEditing={() => {
              if (code.length === 6) finish();
            }}
          />
          <Button title={c('submit')} loading={busy} disabled={!selected || code.length !== 6} onPress={finish} />
          <Button
            title={i.t('common.cancel')}
            variant="plain"
            disabled={busy}
            onPress={() =>
              void run(async () => {
                clear();
                await api.cancel();
              })
            }
          />
        </>
      )}
    </View>
  );
}
