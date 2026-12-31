import { DEAL_STAGES, isClosed, isDateKey, type Deal, type HolidayKind } from '@nforce/core';
import { useState } from 'react';
import { Switch, View } from 'react-native';

import { errorMessage, useDealActivity, useSaveDeal, useSaveHoliday, useSaveLeavePolicy } from '@/data/queries';
import type { Holiday, LeaveRules } from '@/data/types';
import { useI18n } from '@/i18n';
import { Button } from './Button';
import { EmployeeChoice } from './EmployeeFields';
import { Text } from './Text';
import { DeskField, Facts, Notice, RecordPanel } from './Workspace';

export function DealPanel({ deal, manage, close }: { deal: Deal | null; manage: boolean; close: () => void }) {
  const { t, tag } = useI18n();
  const history = useDealActivity(deal?.id);
  const save = useSaveDeal();
  const [name, setName] = useState(deal?.name ?? '');
  const [account, setAccount] = useState(deal?.account ?? '');
  const [amount, setAmount] = useState(deal ? Math.floor(deal.amountMinor / 100) + '.' + String(deal.amountMinor % 100).padStart(2, '0') : '');
  const [date, setDate] = useState(deal?.closeDate ?? '');
  const [stage, setStage] = useState<Deal['stage']>(deal?.stage ?? 'lead');
  const [reason, setReason] = useState('');
  const [invalid, setInvalid] = useState(false);
  const currency = deal?.currency ?? 'PHP';
  const submit = () => {
    const [whole, fraction = ''] = amount.split('.');
    const amountMinor = Number(whole + fraction.padEnd(2, '0'));
    if (
      !name.trim() ||
      !account.trim() ||
      !isDateKey(date) ||
      !/^\d+(?:\.\d{1,2})?$/.test(amount) ||
      !Number.isSafeInteger(amountMinor) ||
      (stage === 'lost' && !reason.trim())
    ) {
      setInvalid(true);
      return;
    }
    setInvalid(false);
    save.mutate(
      { name, account, amountMinor, closeDate: date, stage, reason, ...(deal ? { id: deal.id, version: deal.version ?? 1 } : {}) },
      { onSuccess: close },
    );
  };
  return (
    <RecordPanel title={deal?.name ?? t('crm.new')} close={close} busy={save.isPending}>
      {deal && (!manage || isClosed(deal.stage)) ? (
        <Facts
          rows={[
            [t('field.account'), account],
            [t('field.stage.deal'), t(`crm.stage.${stage}`)],
            [t('field.amount'), amount + ' ' + currency],
            [t('field.closeDate'), date || '—'],
          ]}
        />
      ) : (
        <>
          <DeskField label={t('field.name')} value={name} onChangeText={setName} maxLength={200} />
          <DeskField label={t('field.account')} value={account} onChangeText={setAccount} maxLength={200} />
          <DeskField
            label={t('field.amount') + ' (' + currency + ')'}
            value={amount}
            keyboardType="decimal-pad"
            onChangeText={setAmount}
          />
          <DeskField label={t('field.closeDate')} value={date} onChangeText={setDate} placeholder="YYYY-MM-DD" />
          <EmployeeChoice
            label={t('field.stage.deal')}
            choices={DEAL_STAGES.map((value) => ({ value, label: t(`crm.stage.${value}`) }))}
            value={stage}
            onChange={(v) => setStage(v as Deal['stage'])}
          />
          {stage === 'lost' && <DeskField label={t('desk.reason')} value={reason} onChangeText={setReason} maxLength={500} />}
          {invalid && <Notice error>{t('crm.invalid')}</Notice>}
          {save.isError && <Notice error>{errorMessage(save.error, t('common.errorBody'))}</Notice>}
          <Button title={t('common.save')} onPress={submit} loading={save.isPending} />
        </>
      )}
      {deal && (
        <View style={{ gap: 8 }}>
          <Text variant="headline">{t('crm.history')}</Text>
          {history.isError && <Notice error>{errorMessage(history.error, t('common.errorBody'))}</Notice>}
          {!history.isError && history.data?.length === 0 && <Text>—</Text>}
          {!history.isError && history.data?.map((a, i) => (
            <Text key={a.at + i} variant="footnote">
              {new Date(a.at).toLocaleString(tag)} · {t(`crm.${a.action}`)} · {t(`crm.stage.${a.stage}`)}
            </Text>
          ))}
        </View>
      )}
    </RecordPanel>
  );
}

export function HolidayPanel({ holiday, close }: { holiday: Holiday | null; close: () => void }) {
  const { t } = useI18n();
  const save = useSaveHoliday();
  const [name, setName] = useState(holiday?.name ?? '');
  const [date, setDate] = useState<string>(holiday?.date ?? '');
  const [kind, setKind] = useState<HolidayKind>(holiday?.kind ?? 'regular');
  const [invalid, setInvalid] = useState(false);
  const submit = () => {
    if (!isDateKey(date) || !name.trim()) {
      setInvalid(true);
      return;
    }
    setInvalid(false);
    const input = { name, date, kind };
    save.mutate(holiday ? [input, holiday] : [input], { onSuccess: close });
  };
  return (
    <RecordPanel title={holiday?.name ?? t('admin.newHoliday')} close={close} busy={save.isPending}>
      <DeskField label={t('field.name.holiday')} value={name} onChangeText={setName} maxLength={120} />
      <DeskField label={t('field.date')} value={date} onChangeText={setDate} placeholder="YYYY-MM-DD" editable={!holiday} />
      <EmployeeChoice
        label={t('field.kind')}
        value={kind}
        choices={(['regular', 'special'] as const).map((value) => ({ value, label: t(`opt.holiday.${value}`) }))}
        onChange={(v) => setKind(v as HolidayKind)}
      />
      <Notice error={invalid}>{t('admin.futureHoliday')}</Notice>
      {save.isError && <Notice error>{errorMessage(save.error, t('common.errorBody'))}</Notice>}
      <Button title={t('common.save')} loading={save.isPending} onPress={submit} />
    </RecordPanel>
  );
}

export function LeaveRulesPanel({ policy, close }: { policy: LeaveRules; close: () => void }) {
  const { t } = useI18n();
  const save = useSaveLeavePolicy();
  const [days, setDays] = useState(String(policy.annualDays));
  const [notice, setNotice] = useState(String(policy.minNoticeDays));
  const [max, setMax] = useState(String(policy.maxConsecutiveDays));
  const [half, setHalf] = useState(policy.allowHalfDays);
  const valid =
    /^\d+(?:\.[05])?$/.test(days) &&
    Number(days) <= 366 &&
    /^\d+$/.test(notice) &&
    Number(notice) <= 366 &&
    /^\d+$/.test(max) &&
    Number(max) > 0 &&
    Number(max) <= 366;
  const submit = () =>
    save.mutate(
      { ...policy, annualDays: Number(days), minNoticeDays: Number(notice), maxConsecutiveDays: Number(max), allowHalfDays: half },
      { onSuccess: close },
    );
  return (
    <RecordPanel title={policy.name} close={close} busy={save.isPending}>
      <Notice error={!valid}>{t('admin.leaveHint')}</Notice>
      <DeskField label={t('admin.starting')} value={days} onChangeText={setDays} keyboardType="decimal-pad" />
      <DeskField label={t('admin.notice')} value={notice} onChangeText={setNotice} keyboardType="number-pad" />
      <DeskField label={t('admin.maximum')} value={max} onChangeText={setMax} keyboardType="number-pad" />
      <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' }}>
        <Text>{t('timeoff.halfDay')}</Text>
        <Switch accessibilityLabel={t('timeoff.halfDay')} value={half} onValueChange={setHalf} />
      </View>
      {save.isError && <Notice error>{errorMessage(save.error, t('common.errorBody'))}</Notice>}
      <Button title={t('common.save')} disabled={!valid} loading={save.isPending} onPress={submit} />
    </RecordPanel>
  );
}
