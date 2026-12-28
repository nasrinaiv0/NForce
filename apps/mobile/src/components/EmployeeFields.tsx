import { searchItems } from '@nforce/core';
import { useState } from 'react';
import { View } from 'react-native';

import type { RecordDraft } from '@/data/personnel';
import type { EmployeeRecordField } from '@/data/types';
import { useTheme } from '@/design/theme';
import { useI18n, type MessageKey } from '@/i18n';
import { AuthField } from './AuthLayout';
import { Button } from './Button';
import { Icon } from './Icon';
import { SearchField } from './ListToolbar';
import { Text } from './Text';
import { Touchable } from './Touchable';

interface Choice {
  value: string;
  label: string;
  description?: string;
}

/** A compact, searchable single selection. Keep the current value visible when closed. */
export function EmployeeChoice({
  label,
  choices,
  value,
  onChange,
  searchLabel,
}: {
  label: string;
  choices: readonly Choice[];
  value: string;
  onChange: (value: string) => void;
  searchLabel?: string;
}) {
  const t = useTheme();
  const i18n = useI18n();
  const [expanded, setExpanded] = useState(false);
  const [search, setSearch] = useState('');
  const [limit, setLimit] = useState(20);
  const selected = choices.find((option) => option.value === value);
  const matches = expanded ? searchItems(choices, search, (option) => [option.label, option.description]) : [];
  const toggle = () => {
    setSearch('');
    setLimit(20);
    setExpanded(!expanded);
  };
  const current = selected?.label ?? i18n.t('people.choose');
  return (
    <View style={{ gap: t.space.xs }}>
      <Touchable
        accessibilityLabel={[label, current, selected?.description].filter(Boolean).join(', ')}
        accessibilityState={{ expanded }}
        feedback="highlight"
        onPress={toggle}
        style={{ minHeight: t.minTouch, flexDirection: 'row', alignItems: 'center', gap: t.space.md, paddingVertical: t.space.sm }}
      >
        <View style={{ flex: 1, gap: t.space.xs }}>
          <Text variant="footnote" weight="600" color="textSecondary">
            {label}
          </Text>
          <Text color={selected ? 'text' : 'primary'}>{current}</Text>
        </View>
        <Icon name={expanded ? 'chevronUp' : 'chevronDown'} size={16} color={t.colors.primary} />
      </Touchable>
      {expanded && (
        <View style={{ gap: t.space.xs, padding: t.space.sm, backgroundColor: t.colors.fill, borderRadius: t.shape.control }}>
          {(choices.length > 8 || searchLabel) && (
            <SearchField
              value={search}
              onChange={(next) => {
                setSearch(next);
                setLimit(20);
              }}
              placeholder={searchLabel ?? i18n.t('list.search')}
            />
          )}
          {matches.slice(0, limit).map((choice) => (
            <Touchable
              key={choice.value}
              accessibilityRole="radio"
              accessibilityLabel={[choice.label, choice.description].filter(Boolean).join(', ')}
              accessibilityState={{ checked: choice.value === value }}
              onPress={() => {
                onChange(choice.value);
                toggle();
              }}
              feedback="highlight"
              style={{
                minHeight: t.minTouch,
                flexDirection: 'row',
                alignItems: 'center',
                gap: t.space.sm,
                paddingHorizontal: t.space.sm,
              }}
            >
              <Icon
                name={choice.value === value ? 'checkCircle' : 'circle'}
                size={20}
                color={choice.value === value ? t.colors.primary : t.colors.textSecondary}
              />
              <View style={{ flex: 1 }}>
                <Text variant="subhead">{choice.label}</Text>
                {choice.description && (
                  <Text variant="caption" color="textSecondary">
                    {choice.description}
                  </Text>
                )}
              </View>
            </Touchable>
          ))}
          {!matches.length && (
            <Text variant="footnote" color="textSecondary">
              {i18n.t('list.noMatches')}
            </Text>
          )}
          {matches.length > limit && (
            <Button title={i18n.t('common.seeAll')} variant="plain" onPress={() => setLimit(matches.length)} />
          )}
        </View>
      )}
    </View>
  );
}

const recordFields: readonly { key: EmployeeRecordField; label: MessageKey; kind?: 'date' | 'email' | 'phone' }[] = [
  { key: 'employeeId', label: 'people.employeeId' },
  { key: 'workEmail', label: 'people.workEmail', kind: 'email' },
  { key: 'hireDate', label: 'people.hireDate', kind: 'date' },
  { key: 'regularizedOn', label: 'people.regularizedOn', kind: 'date' },
  { key: 'payGrade', label: 'people.payGrade' },
  { key: 'mobile', label: 'people.mobile', kind: 'phone' },
  { key: 'birthday', label: 'people.birthday', kind: 'date' },
  { key: 'personalEmail', label: 'people.personalEmail', kind: 'email' },
  { key: 'address', label: 'people.address' },
  { key: 'emergencyName', label: 'people.form.emergencyName' },
  { key: 'emergencyRelationship', label: 'people.form.relationship' },
  { key: 'emergencyPhone', label: 'people.form.phone', kind: 'phone' },
];

export function EmployeeRecordFields({
  values,
  onChange,
  valid,
}: {
  values: RecordDraft;
  onChange: (values: RecordDraft) => void;
  valid: boolean;
}) {
  const [expanded, setExpanded] = useState(false);
  const t = useTheme();
  const { t: tr } = useI18n();
  const none = { label: tr('people.none'), value: '' };
  const set = (key: EmployeeRecordField, value: string) => onChange({ ...values, [key]: value });
  return (
    <View style={{ gap: t.space.md }}>
      <Touchable
        accessibilityState={{ expanded }}
        accessibilityLabel={tr('people.form.record')}
        feedback="highlight"
        onPress={() => setExpanded(!expanded)}
        style={{ minHeight: t.minTouch, flexDirection: 'row', alignItems: 'center', gap: t.space.sm }}
      >
        <Icon name="shield" size={18} color={t.colors.textSecondary} />
        <Text weight="600" style={{ flex: 1 }}>
          {tr('people.form.record')}
        </Text>
        <Icon name={expanded ? 'chevronUp' : 'chevronDown'} size={16} color={t.colors.primary} />
      </Touchable>
      {expanded && (
        <>
          <Text variant="footnote" color="textSecondary">
            {tr('people.confidentialFooter')} {tr('people.form.dates')}
          </Text>
          <EmployeeChoice
            label={tr('people.employmentType')}
            value={values.employmentType ?? ''}
            onChange={(v) => set('employmentType', v)}
            choices={[
              none,
              ...(['regular', 'probationary', 'project'] as const).map((value) => ({ value, label: tr(`people.type.${value}`) })),
            ]}
          />
          <EmployeeChoice
            label={tr('people.arrangement')}
            value={values.workArrangement ?? ''}
            onChange={(v) => set('workArrangement', v)}
            choices={[
              none,
              ...(['onsite', 'hybrid', 'remote'] as const).map((value) => ({ value, label: tr(`people.arr.${value}`) })),
            ]}
          />
          {recordFields.map(({ key, label, kind }) => (
            <AuthField
              key={key}
              label={tr(label)}
              value={values[key] ?? ''}
              onChangeText={(v) => set(key, v)}
              placeholder={kind === 'date' ? 'YYYY-MM-DD' : undefined}
              maxLength={kind === 'date' ? 10 : 200}
              autoComplete="off"
              autoCorrect={false}
              autoCapitalize="none"
              keyboardType={kind === 'email' ? 'email-address' : kind === 'phone' ? 'phone-pad' : 'default'}
            />
          ))}
        </>
      )}
      {!valid && (
        <Text accessibilityRole="alert" color="danger" variant="footnote">
          {tr('people.form.invalidRecord')}
        </Text>
      )}
    </View>
  );
}
