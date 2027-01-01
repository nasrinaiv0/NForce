import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { Platform, View } from 'react-native';
import { batchSchema, csvHeaders, previewImport, type DirectoryBatch, type RowIssue } from '@/data/directoryBatch';
import { workspaceCall, keys, errorMessage, useEmployeeUnits } from '@/data/queries';
import type { DirectoryEntry, EmployeeUnits, SessionInfo } from '@/data/types';
import { useI18n } from '@/i18n';
import { useCopy, type Copy } from '@/i18n/copy';
import { usePreference } from '@/state/preferences';
import { Button } from './Button';
import { DeskSelect } from './DeskChoices';
import { GridTable } from './GridTable';
import { ErrorState, LoadingBlock } from './Screen';
import { Text } from './Text';
import { DeskField, Notice, PersonCell, RecordPanel } from './Workspace';

const messages = (l: Copy): Record<RowIssue, string> => ({
  header: l('Use the exact template headers.', 'Usa los encabezados de la plantilla.', 'Gamitin ang mga heading ng template.'),
  file: l(
    'Check the CSV quoting and encoding.',
    'Revisa las comillas y la codificación CSV.',
    'Suriin ang mga panipi at encoding ng CSV.',
  ),
  size: l('Use 1–100 rows and up to 500 KB.', 'Usa 1–100 filas y hasta 500 KB.', 'Gumamit ng 1–100 hilera, hanggang 500 KB.'),
  email: l('Invalid email', 'Correo inválido', 'Maling email'),
  name: l('Check name', 'Revisa el nombre', 'Suriin ang pangalan'),
  duplicate: l('Duplicate email', 'Correo repetido', 'Paulit-ulit na email'),
  title: l('Check job title', 'Revisa el cargo', 'Suriin ang posisyon'),
  role: l('Role not assignable', 'Rol no asignable', 'Hindi puwedeng italaga ang tungkulin'),
  manager: l('Unknown or ambiguous manager', 'Jefe desconocido o ambiguo', 'Hindi malinaw o kilala ang tagapamahala'),
  department: l('Unknown or ambiguous department', 'Departamento desconocido o ambiguo', 'Hindi kilala ang departamento'),
  team: l('Team and department do not match', 'Equipo y departamento no coinciden', 'Hindi tugma ang pangkat at departamento'),
  columns: l('Wrong column count', 'Cantidad de columnas incorrecta', 'Maling bilang ng mga hanay'),
});
type Props = {
  session: SessionInfo;
  version: number;
  staff: readonly DirectoryEntry[];
  users: string[];
  close: () => void;
  done: (n: number) => void;
};
export function DirectoryBatchPanel({ session, version, staff, users, close, done }: Props) {
  const l = useCopy(),
    i = useI18n(),
    qc = useQueryClient();
  const units = useEmployeeUnits(true),
    [review, setReview] = useState<DirectoryBatch>();
  const call = workspaceCall([usePreference('backend'), session.organization.id, session.user.id, session.role]);
  const save = useMutation({
    mutationFn: (batch: DirectoryBatch) => call(client => client.directoryBatch(version, batch)),
    onSuccess: async (n) => {
      await qc.invalidateQueries({ queryKey: keys.all });
      done(n);
    },
    gcTime: 0,
  });
  const live = usePreference('backend') === 'live';
  const title = users.length
    ? l('Transfer employees', 'Transferir empleados', 'Ilipat ang mga empleyado')
    : l('Import employees', 'Importar empleados', 'Mag-import ng mga empleyado');
  const apply = users.length
    ? l('Apply transfer', 'Aplicar traslado', 'Ilapat ang paglipat')
    : live
      ? l('Create invitations', 'Crear invitaciones', 'Gumawa ng mga imbitasyon')
      : l('Add sample employees', 'Agregar empleados de muestra', 'Magdagdag ng halimbawang empleyado');
  return (
    <RecordPanel title={title} close={close} busy={save.isPending}>
      {units.isError ? (
        <ErrorState onRetry={() => void units.refetch()} />
      ) : !units.data ? (
        <LoadingBlock />
      ) : users.length ? (
        <Transfer staff={staff} users={users} units={units.data} review={review} stage={setReview} />
      ) : (
        <ImportForm session={session} staff={staff} units={units.data} review={review} stage={setReview} />
      )}
      {save.isError && <Notice error>{errorMessage(save.error, i.t('common.errorBody'))}</Notice>}
      {review && (
        <>
          {!users.length && (
            <Notice>
              {live
                ? l(
                    'Each recipient accepts in NForce using their verified email. No email is sent. The account profile supplies the name.',
                    'Cada destinatario acepta en NForce con su correo verificado. No se envían correos. El perfil aporta el nombre.',
                    'Tatanggapin ang imbitasyon sa NForce gamit ang beripikadong email. Walang email na ipapadala. Mula sa profile ang pangalan.',
                  )
                : l(
                    'Sample records only. This tab resets on reload.',
                    'Solo datos de muestra. Se restablecen al recargar.',
                    'Mga halimbawang tala lamang. Mawawala kapag ni-reload.',
                  )}
            </Notice>
          )}
          <Button
            title={apply + ' · ' + (review.kind === 'invite' ? review.rows.length : review.users.length)}
            loading={save.isPending}
            onPress={() => save.mutate(review)}
          />
          <Button
            title={l('Back to editing', 'Volver a editar', 'Bumalik sa pag-edit')}
            variant="plain"
            disabled={save.isPending}
            onPress={() => {
              save.reset();
              setReview(undefined);
            }}
          />
        </>
      )}
    </RecordPanel>
  );
}
type Mode = {
  staff: readonly DirectoryEntry[];
  units: EmployeeUnits;
  review?: DirectoryBatch;
  stage: (input: DirectoryBatch) => void;
};
function ImportForm({ session, staff, units, review, stage }: Mode & { session: SessionInfo }) {
  const [raw, set] = useState(''),
    [fileError, fail] = useState(false);
  const l = useCopy(),
    i = useI18n(),
    errors = messages(l);
  const data = previewImport(raw, staff, units, session.capabilities.assignableRoles);
  if (review?.kind === 'invite')
    return (
      <GridTable
        rows={review.rows}
        rowKey={(r) => r.email}
        columns={[
          { key: 'person', title: i.t('field.name'), width: 170, render: (r) => <PersonCell name={r.name} meta={r.email} /> },
          {
            key: 'role',
            title: i.t('field.role'),
            width: 105,
            render: (r) => <PersonCell name={r.title} meta={i.t(`role.${r.role}`)} />,
          },
          {
            key: 'placement',
            title: i.t('field.manager'),
            width: 132,
            render: (r) => (
              <PersonCell
                name={staff.find((x) => x.person.id === r.managerId)?.person.name ?? '—'}
                meta={[
                  units.departments.find((d) => d.id === r.departmentId)?.name,
                  units.teams.find((t) => t.id === r.teamId)?.name,
                ]
                  .filter(Boolean)
                  .join(' · ')}
              />
            ),
          },
        ]}
      />
    );
  const pick = () => {
    const file = document.createElement('input');
    file.type = 'file';
    file.accept = '.csv,text/csv';
    file.onchange = async () => {
      const f = file.files?.[0];
      if (!f) return;
      try {
        if (f.size > 512000) throw new Error();
        const decoded = new TextDecoder('utf-8', { fatal: true }).decode(await f.arrayBuffer());
        set(decoded);
        fail(false);
      } catch {
        set('');
        fail(true);
      }
    };
    file.click();
  };
  const template = async () => {
    const { downloadBlob } = await import('@/data/tableDownload');
    downloadBlob(
      'nforce-employees.csv',
      new Blob(['\uFEFF' + csvHeaders.join(',') + '\r\n'], { type: 'text/csv;charset=utf-8' }),
    );
  };
  return (
    <>
      <Text variant="subhead">
        {l(
          'Upload a UTF-8 CSV or paste rows with headers. Use a unique manager name or user ID. Department and team may be blank.',
          'Carga un CSV UTF-8 o pega las filas con sus encabezados. Usa el nombre único o ID del jefe. El departamento y equipo son opcionales.',
          'Mag-upload ng UTF-8 CSV o mag-paste ng mga hilera na may header. Gamitin ang natatanging pangalan o ID ng tagapamahala. Opsyonal ang departamento at pangkat.',
        )}
      </Text>
      <Text variant="footnote" selectable color="textSecondary">
        {csvHeaders.join(',')}
      </Text>
      <Text variant="footnote" selectable color="textSecondary">
        {i.t('field.role')} · {session.capabilities.assignableRoles.filter((k) => k !== 'owner').join(', ')}
      </Text>
      {Platform.OS === 'web' && (
        <View style={{ flexDirection: 'row', gap: 8, flexWrap: 'wrap' }}>
          <Button size="small" variant="tonal" title={l('Choose CSV', 'Elegir CSV', 'Pumili ng CSV')} onPress={pick} />
          <Button
            size="small"
            variant="plain"
            title={l('Download template', 'Descargar plantilla', 'I-download ang template')}
            onPress={() => void template()}
          />
        </View>
      )}
      <DeskField
        label="CSV"
        multiline
        autoCorrect={false}
        autoCapitalize="none"
        style={{ minHeight: 148 }}
        value={raw}
        onChangeText={(text) => {
          fail(false);
          set(text);
        }}
      />
      {fileError && <Notice error>{errors.file + ' ' + errors.size}</Notice>}
      {raw
        ? data.issues.slice(0, 8).map(({ key, row }) => (
            <Notice key={key + row} error>
              {'#' + row + ' · ' + errors[key]}
            </Notice>
          ))
        : null}
      {data.issues.length > 8 && <Text variant="footnote">+ {data.issues.length - 8}</Text>}
      <Button
        title={l('Review', 'Revisar', 'Suriin') + ' · ' + data.rows.length}
        disabled={!raw || !!data.issues.length}
        onPress={() => stage({ kind: 'invite', rows: data.rows })}
      />
    </>
  );
}
function Transfer({ users, staff, units, stage, review }: Mode & { users: string[] }) {
  const l = useCopy(),
    i = useI18n();
  const [manager, setManager] = useState(''),
    [title, setTitle] = useState(''),
    [department, select] = useState('-'),
    [team, setTeam] = useState('');
  const keep = l('Keep current', 'Conservar', 'Panatilihin'),
    none = l('Unassigned', 'Sin asignar', 'Walang nakatalaga');
  const input: DirectoryBatch = {
    kind: 'transfer',
    users,
    change: {
      ...(manager ? { managerId: manager } : {}),
      ...(title.trim() ? { title: title.trim() } : {}),
      ...(department === '-' ? {} : { placement: { departmentId: department || null, teamId: team || null } }),
    },
  };
  if (review?.kind === 'transfer')
    return (
      <>
        <Notice>
          {l(
            'Check the new reporting lines before applying. Pending approvals will be routed again.',
            'Comprueba la jerarquía. Las aprobaciones pendientes se reasignarán.',
            'Suriin ang bagong pamamahala. Ililipat ang mga nakabinbing pag-apruba.',
          )}
        </Notice>
        <GridTable
          rows={staff.filter((p) => users.includes(p.person.id))}
          rowKey={(p) => p.person.id}
          columns={[
            {
              key: 'person',
              title: i.t('field.name'),
              width: 130,
              render: (p) => <PersonCell name={p.person.name} meta={title || p.person.title} />,
            },
            {
              key: 'manager',
              title: i.t('field.manager'),
              width: 110,
              render: (p) => (
                <Text variant="footnote">
                  {(manager ? staff.find((r) => r.person.id === manager)?.person.name : p.manager?.name) ?? none}
                </Text>
              ),
            },
            {
              key: 'team',
              title: i.t('field.team'),
              width: 114,
              render: (p) => (
                <PersonCell
                  name={department === '-' ? p.department : (units.departments.find((d) => d.id === department)?.name ?? none)}
                  meta={department === '-' ? p.teamName : (units.teams.find((t) => t.id === team)?.name ?? none)}
                />
              ),
            },
          ]}
        />
      </>
    );
  return (
    <>
      <DeskSelect
        label={i.t('field.manager')}
        value={manager}
        onChange={setManager}
        options={[
          { id: '', label: keep },
          ...staff
            .filter((p) => !users.includes(p.person.id))
            .map((p) => ({ id: p.person.id, label: p.person.name, meta: p.person.title + ' · ' + p.department })),
        ]}
      />
      <DeskField label={i.t('field.title')} value={title} onChangeText={setTitle} placeholder={keep} maxLength={120} />
      <DeskSelect
        label={i.t('field.department')}
        value={department}
        onChange={(id) => {
          select(id);
          setTeam('');
        }}
        options={[
          { id: '-', label: keep },
          { id: '', label: none },
          ...units.departments.map((d) => ({ id: d.id, label: d.name })),
        ]}
      />
      {department !== '-' && (
        <DeskSelect
          label={i.t('field.team')}
          value={team}
          onChange={setTeam}
          options={[
            { id: '', label: none },
            ...units.teams.filter((t) => t.departmentId === (department || null)).map((t) => ({ id: t.id, label: t.name })),
          ]}
        />
      )}
      <Button
        title={l('Review transfer', 'Revisar traslado', 'Suriin ang paglipat') + ' · ' + users.length}
        disabled={!batchSchema.safeParse(input).success}
        onPress={() => stage(input)}
      />
    </>
  );
}
