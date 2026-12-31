import { useState } from 'react';
import { Platform, View } from 'react-native';

import { documentText, offsetDate, peopleOpsCommand, retentionDays, type DocumentRecord, type Incident } from '@/data/peopleOps';
import { usePeopleOpsDetail } from '@/data/peopleOpsQueries';
import { useTheme } from '@/design/theme';
import { Button } from './Button';
import { Pill } from './Display';
import { EmployeeChoice } from './EmployeeFields';
import { ErrorState, LoadingBlock } from './Screen';
import { Text } from './Text';
import { Facts, Notice } from './Workspace';
import {
  Board,
  Cell,
  Check,
  DateField,
  EmployeePicker,
  Field,
  Hint,
  Line,
  Panel,
  Person,
  ProfileLink,
  Save,
  reference,
  useEditor,
  useOps,
  type Submit,
} from './peopleOpsKit';

function fileState(d: DocumentRecord, today: string) {
  if (d.archived) return 'archived';
  if (d.retainUntil <= today) return 'reviewDue';
  if (!d.shared) return 'private';
  return d.acknowledged ? 'acknowledged' : 'awaiting';
}

export function EmployeeDocuments() {
  const { data, t, manager, name, date } = useOps();
  const editor = useEditor(data.documents);
  const { row } = editor;
  return (
    <>
      <Board
        rows={data.documents}
        title={t(manager ? 'files' : 'documents')}
        hint={manager ? t('filesHint') : undefined}
        add={manager ? t('addDocument') : undefined}
        select={editor.select}
        empty="noDocuments"
        label={(r) => [r.title, name(r.employee), t(r.category), t(fileState(r, data.today))].join(', ')}
        columns={[
          {
            key: 'file',
            title: t('document'),
            width: 220,
            render: (d) => (
              <View style={{ gap: 4 }}>
                <Text variant="subhead" weight="600">
                  {d.title}
                </Text>
                <Hint>{t(d.category)}</Hint>
              </View>
            ),
          },
          {
            key: 'status',
            title: t('status'),
            width: 175,
            render: (d) => {
              const state = fileState(d, data.today);
              return (
                <Pill
                  label={t(state)}
                  icon={state === 'private' ? 'lock' : undefined}
                  tone={
                    state === 'acknowledged'
                      ? 'success'
                      : state === 'reviewDue'
                        ? 'danger'
                        : state === 'awaiting'
                          ? 'warning'
                          : 'neutral'
                  }
                />
              );
            },
          },
          { key: 'who', title: t('employee'), width: 220, render: (d) => <Person id={d.employee} /> },
          { key: 'issued', title: t('issued'), width: 125, render: (d) => <Cell>{date(d.issued)}</Cell> },
          { key: 'review', title: t('retain'), width: 155, render: (d) => <Cell>{date(d.retainUntil)}</Cell> },
        ]}
      />
      <Panel editor={editor} title={row?.title ?? t('addDocument')} subtitle={row ? name(row.employee) : t('files')}>
        {row ? <DocumentReader row={row} close={editor.close} submit={editor.submit} /> : <NewDocument submit={editor.submit} />}
      </Panel>
    </>
  );
}

/** The browser reads text in memory. Never retain file handles, paths, object URLs or local copies. */
function importText(onText: (text: string) => void, onError: () => void) {
  if (typeof document === 'undefined') return onError();
  const input = document.createElement('input');
  input.type = 'file';
  input.accept = '.txt,text/plain';
  input.onchange = async () => {
    const file = input.files?.[0];
    if (!file) return;
    if (!/\.txt$/i.test(file.name) || file.size > 96000 || (file.type && file.type !== 'text/plain')) return onError();
    try {
      const text = new TextDecoder('utf-8', { fatal: true }).decode(await file.arrayBuffer());
      const parsed = documentText.safeParse(text);
      if (parsed.success) onText(parsed.data);
      else onError();
    } catch {
      onError();
    }
  };
  input.click();
}

function NewDocument({ submit }: { submit: Submit }) {
  const { data, t, date, controller } = useOps();
  const [employee, setEmployee] = useState('');
  const [category, setCategory] = useState<DocumentRecord['category']>('policy');
  const [title, setTitle] = useState('');
  const [body, setBody] = useState('');
  const [shared, setShared] = useState(false);
  const [fileError, setFileError] = useState(false);
  const change = { kind: 'issue', employee, title, body, category, shared } as const;
  const setText = (value: string) => {
    setFileError(false);
    setBody(value);
  };
  return (
    <>
      <EmployeePicker
        id={employee}
        setId={(value) => {
          setEmployee(value);
          setShared(false);
        }}
      />
      <EmployeeChoice
        label={t('category')}
        value={category}
        onChange={(s) => setCategory(s as DocumentRecord['category'])}
        choices={(['policy', 'certificate', 'letter'] as const).map((value) => ({ value, label: t(value) }))}
      />
      <Field label={t('documentTitle')} value={title} onChange={setTitle} maxLength={120} />
      <View style={{ gap: 8 }}>
        <Field multiline style={{ minHeight: 160 }} label={t('documentBody')} value={body} onChange={setText} />
        <Hint>{t('bodyHint')}</Hint>
        {Platform.OS === 'web' && (
          <Button
            title={t('import')}
            variant="tonal"
            size="small"
            disabled={controller.busy}
            onPress={() => importText(setText, () => setFileError(true))}
          />
        )}
        {fileError && <Notice error>{t('fileError')}</Notice>}
      </View>
      <Check label={t('share')} value={shared} toggle={() => setShared(!shared)} />
      <Facts
        rows={[
          [t('status'), t(shared ? 'awaiting' : 'private')],
          [t('retain'), date(offsetDate(data.today, retentionDays[category]))],
        ]}
      />
      <Hint>{t('retention')}</Hint>
      <Save
        title={t('addDocument')}
        disabled={fileError || !peopleOpsCommand.safeParse(change).success}
        onPress={() => submit(change)}
      />
    </>
  );
}

function DocumentReader({ row, submit, close }: { row: DocumentRecord; submit: Submit; close: () => void }) {
  const { data, controller, t, i, date, person, manager } = useOps();
  const { colors } = useTheme();
  const detail = usePeopleOpsDetail(controller, { kind: 'document', ...reference(row) });
  const [confirm, setConfirm] = useState(false);
  const me = row.employee === data.viewer;
  if (detail.isError)
    return (
      <ErrorState
        onRetry={() => {
          close();
          void controller.reload();
        }}
      />
    );
  if (detail.data?.kind !== 'document') return <LoadingBlock />;
  return (
    <>
      <Facts
        rows={[
          [t('category'), t(row.category)],
          [t('status'), t(fileState(row, data.today))],
          [t('issued'), date(row.issued)],
          [t('retain'), date(row.retainUntil)],
        ]}
      />
      <Text variant="callout" style={{ padding: 16, backgroundColor: colors.fill, borderRadius: 10, lineHeight: 23 }}>
        {detail.data.body}
      </Text>
      {row.acknowledged && (
        <Pill
          icon="checkCircle"
          tone="success"
          label={
            t('acknowledged') +
            ' · ' +
            new Intl.DateTimeFormat(i.tag, { dateStyle: 'medium', timeStyle: 'short' }).format(new Date(row.acknowledged))
          }
        />
      )}
      {me && !row.acknowledged && (
        <>
          <Check label={t('readConfirm')} value={confirm} toggle={() => setConfirm(!confirm)} />
          <Save title={t('acknowledge')} disabled={!confirm} onPress={() => submit({ kind: 'acknowledge', ...reference(row) })} />
        </>
      )}
      {!me && manager && (
        <>
          <Hint>{t('retention')}</Hint>
          {!row.archived && (!person(row.employee)?.protected || data.access === 'owner') && (
            <>
              <Check label={t('archiveHint')} value={confirm} toggle={() => setConfirm(!confirm)} />
              <Save
                secondary
                title={t('archive')}
                disabled={!confirm}
                onPress={() => submit({ kind: 'archive', ...reference(row) })}
              />
            </>
          )}
          <ProfileLink id={row.employee} close={close} />
        </>
      )}
    </>
  );
}

export function DisciplinaryCases() {
  const { data, t, name, date } = useOps();
  const editor = useEditor(data.cases);
  const { row } = editor;
  if (data.access !== 'hr') return null;
  return (
    <>
      <Board
        rows={data.cases}
        title={t('discipline')}
        hint={t('casesHint')}
        add={t('openCase')}
        select={editor.select}
        empty="noCases"
        label={(r) => [name(r.employee), t(r.category), t(r.state), date(r.occurred)].join(', ')}
        columns={[
          { key: 'who', title: t('employee'), width: 220, render: (r) => <Person id={r.employee} /> },
          { key: 'category', title: t('category'), width: 165, render: (r) => <Cell>{t(r.category)}</Cell> },
          {
            key: 'state',
            title: t('status'),
            width: 136,
            render: (r) => <Pill label={t(r.state)} tone={r.state === 'closed' ? 'neutral' : 'warning'} />,
          },
          { key: 'occurred', title: t('occurred'), width: 145, render: (r) => <Cell>{date(r.occurred)}</Cell> },
          { key: 'updated', title: t('updated'), width: 130, render: (r) => <Cell>{date(r.updated)}</Cell> },
        ]}
      >
        <Pill tone="warning" label={t('hrOnly')} icon="lock" />
      </Board>
      <Panel editor={editor} title={row ? name(row.employee) : t('openCase')} subtitle={t('hrOnly')}>
        {row ? <CaseTimeline row={row} close={editor.close} submit={editor.submit} /> : <NewCase submit={editor.submit} />}
      </Panel>
    </>
  );
}

function NewCase({ submit }: { submit: Submit }) {
  const { data, t } = useOps();
  const [employee, setEmployee] = useState('');
  const [category, setCategory] = useState<Incident['category']>('conduct');
  const [occurred, setOccurred] = useState<string>(data.today);
  const [note, setNote] = useState('');
  const change = { kind: 'openCase', employee, category, occurred, note } as const;
  return (
    <>
      <EmployeePicker id={employee} setId={setEmployee} />
      <EmployeeChoice
        label={t('category')}
        value={category}
        onChange={(s) => setCategory(s as Incident['category'])}
        choices={(['conduct', 'attendance', 'performance', 'safety'] as const).map((value) => ({ value, label: t(value) }))}
      />
      <DateField label={t('occurred')} value={occurred} onChange={setOccurred} />
      <Field label={t('note')} value={note} onChange={setNote} multiline maxLength={800} />
      <Hint>{t('casesHint')}</Hint>
      <Save
        title={t('openCase')}
        disabled={!peopleOpsCommand.safeParse(change).success || occurred > data.today}
        onPress={() => submit(change)}
      />
    </>
  );
}

function CaseTimeline({ row, submit, close }: { row: Incident; submit: Submit; close: () => void }) {
  const { controller, t, i, date, person } = useOps();
  const detail = usePeopleOpsDetail(controller, { kind: 'case', ...reference(row) });
  const [note, setNote] = useState('');
  const [resolve, setResolve] = useState(false);
  const { colors } = useTheme();
  const state = resolve ? 'closed' : 'investigating';
  const change = { kind: 'recordCase', ...reference(row), note, state } as const;
  if (detail.isError)
    return (
      <ErrorState
        onRetry={() => {
          close();
          void controller.reload();
        }}
      />
    );
  if (detail.data?.kind !== 'case') return <LoadingBlock />;
  return (
    <>
      <Facts
        rows={[
          [t('category'), t(row.category)],
          [t('occurred'), date(row.occurred)],
          [t('status'), t(row.state)],
        ]}
      />
      <Text variant="headline">{t('timeline')}</Text>
      {detail.data.notes.map((n, index) => (
        <View key={index} style={{ borderLeftWidth: 3, borderLeftColor: colors.primary, paddingLeft: 14, gap: 8 }}>
          <Line>
            <Pill label={t(n.state)} />
            <Hint>{new Intl.DateTimeFormat(i.tag, { dateStyle: 'medium', timeStyle: 'short' }).format(new Date(n.at))}</Hint>
          </Line>
          <Text variant="subhead" weight="600">
            {n.author}
          </Text>
          <Text variant="callout">{n.body}</Text>
        </View>
      ))}
      {row.state !== 'closed' && !person(row.employee)?.protected && (
        <>
          {row.state === 'investigating' && <Check label={t('closeCase')} value={resolve} toggle={() => setResolve(!resolve)} />}
          <Field label={t(resolve ? 'outcome' : 'note')} value={note} onChange={setNote} multiline maxLength={800} />
          <Save
            title={t(resolve ? 'closeCase' : row.state === 'open' ? 'reviewCase' : 'addNote')}
            disabled={!peopleOpsCommand.safeParse(change).success}
            onPress={() => submit(change)}
          />
        </>
      )}
      <ProfileLink id={row.employee} close={close} />
    </>
  );
}
