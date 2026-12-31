import { addDays, isDateKey, localDateKey, type DateKey } from '@nforce/core';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { type ReactNode, useState, useRef } from 'react';
import { View } from 'react-native';
import { currentApi, keys, newIdempotencyKey, errorMessage, useSession } from '@/data/queries';
import {
  decimalMinor,
  decimalText,
  quotaProgress,
  salesInput,
  type SalesWorkspace,
  type SalesPlan,
  type SalesCredit,
  type SalesAccount,
  type SalesCommand,
  type SalesMember,
} from '@/data/salesOps';
import { useViewerKey } from '@/data/workforceQueries';
import { useNow } from '@/hooks/useNow';
import { useCopy } from '@/i18n/copy';
import { Button } from './Button';
import { CheckLine, DeskSelect, MoreRows } from './DeskChoices';
import { GridTable } from './GridTable';
import { ErrorState, LoadingBlock, Screen } from './Screen';
import { Text } from './Text';
import { DeskField, DeskSearch, DeskTabs, Facts, Notice, RecordPanel, matches } from './Workspace';

type Tab = 'pipeline' | 'territories' | 'credits';
type List = 'plans' | 'accounts' | 'access';
type Edit =
  | { kind: 'plan'; plan?: SalesPlan }
  | { kind: 'account'; account: SalesAccount }
  | { kind: 'scope'; member: SalesMember }
  | { kind: 'reverse'; credit: SalesCredit };
const money = (n: number) => '₱' + decimalText(n).replace(/\B(?=(\d{3})+\.)/g, ',');
const horizontal = { flexDirection: 'row', flexWrap: 'wrap', gap: 12, alignItems: 'center' } as const;

export function SalesDesk({ pipeline }: { pipeline: (tabs: ReactNode) => ReactNode }) {
  const viewer = useViewerKey(),
    session = useSession();
  const l = useCopy(),
    [tab, choose] = useState<Tab>('pipeline');
  const tabs = (
    <DeskTabs<Tab>
      value={tab}
      onChange={choose}
      options={[
        { id: 'pipeline', label: l('Pipeline', 'Ventas', 'Mga benta') },
        { id: 'territories', label: l('Territories', 'Territorios', 'Mga teritoryo') },
        { id: 'credits', label: l('Commissions', 'Comisiones', 'Komisyon') },
      ]}
    />
  );
  if (!session.data?.modules.includes('crm'))
    return (
      <Screen>
        {session.isLoading ? (
          <LoadingBlock />
        ) : (
          <Notice error>{l('CRM unavailable.', 'CRM no disponible.', 'Hindi magagamit ang CRM.')}</Notice>
        )}
      </Screen>
    );
  return tab === 'pipeline' ? (
    pipeline(tabs)
  ) : (
    <SalesOperations key={JSON.stringify([viewer, tab])} tab={tab} tabs={tabs} zone={session.data.organization.timeZone} />
  );
}

function SalesOperations({ tab, tabs, zone }: { tab: Tab; tabs: ReactNode; zone: string }) {
  const l = useCopy(),
    viewer = useViewerKey(),
    backend = currentApi();
  const today = localDateKey(useNow(60000), zone);
  const [list, pick] = useState<List>('plans'),
    [search, query] = useState(''),
    [take, limit] = useState(40);
  const [edit, show] = useState<Edit>(),
    [saved, notify] = useState(false);
  const q = useQuery({
    queryKey: [...keys.deals(), 'sales', ...viewer],
    queryFn: () => backend.salesWorkspace(),
    staleTime: 0,
    gcTime: 0,
    refetchInterval: 30000,
    retry: false,
  });
  const page = (content: ReactNode) => (
    <Screen maxWidth={1500} onRefresh={() => q.refetch()}>
      {tabs}
      {content}
    </Screen>
  );
  if (q.isError) return page(<ErrorState onRetry={() => void q.refetch()} />);
  if (!q.data) return page(<LoadingBlock />);
  const s = q.data;
  const manage = s.manage,
    section: List | 'credits' = tab === 'credits' ? 'credits' : list;
  const open = (e: Edit) => {
    notify(false);
    show(e);
  };
  const change = (v: List) => {
    pick(v);
    query('');
    limit(40);
    notify(false);
  };
  const team = new Map(s.members.map((r) => [r.id, r])),
    plansById = new Map(s.plans.map((p) => [p.id, p]));
  const unassigned = l('Unassigned', 'Sin asignar', 'Walang nakatalaga');
  const rep = (p: SalesPlan) =>
    p.userId ? (team.get(p.userId)?.name ?? l('My accounts', 'Mis cuentas', 'Aking mga account')) : unassigned;
  const territory = (a: SalesAccount) => plansById.get(a.planId ?? '')?.name ?? unassigned;
  const held = (r: SalesMember) =>
    s.plans
      .filter((p) => p.userId === r.id)
      .map((p) => p.name)
      .join(', ');
  const plans = s.plans.filter((p) => matches(search, p.name, rep(p)));
  const accounts = s.accounts.filter((a) => matches(search, a.name, territory(a)));
  const members = s.members.filter((r) => matches(search, r.name, held(r)));
  const credits = s.credits.filter((c) => matches(search, c.dealName, c.planName, c.rep, c.date));
  const total =
    section === 'plans'
      ? plans.length
      : section === 'accounts'
        ? accounts.length
        : section === 'access'
          ? members.length
          : credits.length;
  const name = l('Territory', 'Territorio', 'Teritoryo'),
    seller = l('Representative', 'Representante', 'Kinatawan'),
    rate = l('Rate', 'Tasa', 'Porsiyento');
  const limited = l('Assigned accounts', 'Cuentas asignadas', 'Nakatalagang account'),
    whole = l('Full pipeline', 'Todas las cuentas', 'Lahat ng account');
  const empty = l('No matches', 'Sin resultados', 'Walang resulta');
  return page(
    <>
      <View style={horizontal}>
        {section !== 'credits' && (
          <View style={{ minWidth: 210, flexGrow: 1, maxWidth: 300 }}>
            <DeskSelect<List>
              label={l('View', 'Vista', 'Tingnan')}
              value={list}
              onChange={change}
              options={[
                { id: 'plans', label: l('Territory plans', 'Planes de territorio', 'Mga plano') },
                { id: 'accounts', label: l('Customer accounts', 'Cuentas de clientes', 'Mga account ng kliyente') },
                ...(manage ? [{ id: 'access' as const, label: l('Sales access', 'Acceso a ventas', 'Access sa benta') }] : []),
              ]}
            />
          </View>
        )}
        <View style={{ flexGrow: 2, flexBasis: 200 }}>
          <DeskSearch
            value={search}
            onChange={query}
            placeholder={
              section === 'credits'
                ? l('Deal, date or representative', 'Venta, fecha o representante', 'Benta, petsa o kinatawan')
                : l('Name or territory', 'Nombre o territorio', 'Pangalan o teritoryo')
            }
          />
        </View>
        {section === 'plans' && manage && (
          <Button title={l('New territory', 'Nuevo territorio', 'Bagong teritoryo')} onPress={() => open({ kind: 'plan' })} />
        )}
      </View>
      {saved && <Notice>{l('Sales changes saved.', 'Cambios guardados.', 'Na-save ang mga pagbabago.')}</Notice>}
      {section === 'plans' && (
        <>
          <Text color="textSecondary" variant="footnote">
            {l(
              'Quota progress counts eligible PHP wins for the assigned representative in these dates. Terms apply to new wins.',
              'La cuota cuenta ventas en PHP del representante asignado en esas fechas. Las reglas se aplican a ventas nuevas.',
              'Kasama sa quota ang kuwalipikadong benta sa PHP ng nakatalagang kinatawan sa mga petsang ito. Sa bagong benta lamang ang mga patakaran.',
            )}
          </Text>
          <GridTable<SalesPlan>
            rows={plans.slice(0, take)}
            rowKey={(p) => p.id}
            freezeFirst
            emptyLabel={
              !search ? l('No territories assigned.', 'Sin territorios asignados.', 'Walang nakatalagang teritoryo.') : empty
            }
            {...(manage
              ? {
                  rowLabel: (p: SalesPlan) => p.name + ', ' + rep(p),
                  onRowPress: (plan: SalesPlan) => open({ kind: 'plan', plan }),
                }
              : {})}
            columns={[
              { key: 'name', title: name, width: 158, render: (p) => <Text weight="600">{p.name}</Text> },
              { key: 'rep', title: seller, width: 165, render: (p) => <Text>{rep(p)}</Text> },
              {
                key: 'period',
                title: l('Period', 'Período', 'Panahon'),
                width: 194,
                render: (p) => (
                  <Text variant="footnote" tabular>
                    {p.from} – {p.to}
                  </Text>
                ),
              },
              {
                key: 'accounts',
                title: l('Accounts', 'Cuentas', 'Account'),
                align: 'right',
                width: 85,
                render: (p) => <Text tabular>{s.accounts.filter((a) => a.planId === p.id).length}</Text>,
              },
              {
                key: 'quota',
                title: l('Sales quota', 'Cuota de ventas', 'Quota sa benta'),
                width: 148,
                align: 'right',
                render: (p) => <Text tabular>{money(p.quotaMinor)}</Text>,
              },
              {
                key: 'progress',
                title: l('Progress', 'Avance', 'Pag-usad'),
                width: 102,
                align: 'right',
                render: (p) => <Text tabular>{quotaProgress(p, s.credits)}</Text>,
              },
              {
                key: 'rate',
                title: rate,
                width: 92,
                align: 'right',
                render: (p) => <Text tabular>{decimalText(p.rateBps)}%</Text>,
              },
            ]}
          />
        </>
      )}
      {section === 'accounts' && (
        <>
          {manage && (
            <Text variant="footnote" color="textSecondary">
              {l(
                'Select a customer to assign all its opportunities to a territory.',
                'Elige un cliente para asignar sus oportunidades a un territorio.',
                'Pumili ng kliyente para italaga ang lahat ng benta sa isang teritoryo.',
              )}
            </Text>
          )}
          <GridTable<SalesAccount>
            rows={accounts.slice(0, take)}
            rowKey={(a) => a.id}
            emptyLabel={empty}
            {...(manage
              ? {
                  rowLabel: (a: SalesAccount) => a.name + ', ' + territory(a),
                  onRowPress: (account: SalesAccount) => open({ kind: 'account', account }),
                }
              : {})}
            columns={[
              {
                key: 'name',
                title: l('Account', 'Cuenta', 'Account'),
                width: 188,
                render: (a) => <Text weight="600">{a.name}</Text>,
              },
              { key: 'territory', title: name, width: 174, render: (a) => <Text>{territory(a)}</Text> },
              {
                key: 'rep',
                title: seller,
                width: 158,
                render: (a) => <Text>{a.planId ? rep(plansById.get(a.planId)!) : '—'}</Text>,
              },
            ]}
          />
        </>
      )}
      {section === 'access' && manage && (
        <>
          <Text variant="footnote" color="textSecondary">
            {l(
              'Account limits narrow CRM permissions. Grant or revoke CRM access in Organization.',
              'Los límites reducen el acceso. Configura el permiso de CRM en Organización.',
              'Naglilimita lamang ito. Baguhin ang access sa CRM sa Organisasyon.',
            )}
          </Text>
          <GridTable<SalesMember>
            rows={members.slice(0, take)}
            rowKey={(m) => m.id}
            rowLabel={(m) => m.name}
            onRowPress={(member) => open({ kind: 'scope', member })}
            emptyLabel={empty}
            columns={[
              { key: 'person', title: seller, width: 185, render: (r) => <Text weight="600">{r.name}</Text> },
              {
                key: 'enabled',
                title: 'CRM',
                width: 98,
                render: (r) => <Text>{r.enabled ? l('Active', 'Activo', 'Aktibo') : l('Off', 'No', 'Wala')}</Text>,
              },
              {
                key: 'scope',
                title: l('Account limit', 'Límite', 'Limitasyon'),
                width: 174,
                render: (r) => <Text>{r.limited ? limited : whole}</Text>,
              },
              { key: 'territory', title: name, width: 164, render: (r) => <Text>{held(r) || '—'}</Text> },
            ]}
          />
        </>
      )}
      {section === 'credits' && (
        <>
          <Text variant="footnote" color="textSecondary">
            {l(
              'For internal review only. Recording or reversing a commission does not change payroll or send funds.',
              'Solo para revisión interna. Registrar o revertir una comisión no cambia la nómina ni envía fondos.',
              'Para sa panloob na pagsusuri. Ang pagtatala o pagbawi ng komisyon ay walang epekto sa payroll at hindi nagpapadala ng pera.',
            )}
          </Text>
          <GridTable<SalesCredit>
            rows={credits.slice(0, take)}
            rowKey={(c) => c.id}
            freezeFirst
            {...(manage
              ? {
                  rowLabel: (c: SalesCredit) => [c.dealName, c.rep, c.date].join(', '),
                  onRowPress: (credit: SalesCredit) => open({ kind: 'reverse', credit }),
                }
              : {})}
            emptyLabel={search ? empty : l('No eligible wins.', 'Sin ventas elegibles.', 'Walang kuwalipikadong benta.')}
            columns={[
              {
                key: 'deal',
                title: l('Deal', 'Oportunidad', 'Benta'),
                width: 161,
                render: (c) => <Text weight="600">{c.dealName ?? '—'}</Text>,
              },
              {
                key: 'date',
                title: l('Date', 'Fecha', 'Petsa'),
                width: 113,
                render: (c) => (
                  <Text tabular variant="subhead">
                    {c.date}
                  </Text>
                ),
              },
              { key: 'rep', title: seller, width: 143, render: (c) => <Text>{c.rep}</Text> },
              {
                key: 'territory',
                title: name,
                width: 140,
                render: (c) => (
                  <Text>
                    {c.planName} · v{c.planVersion}
                  </Text>
                ),
              },
              {
                key: 'base',
                title: l('Amount', 'Importe', 'Halaga'),
                width: 144,
                align: 'right',
                render: (c) => <Text tabular>{money(c.baseMinor)}</Text>,
              },
              {
                key: 'rate',
                title: rate,
                width: 82,
                align: 'right',
                render: (c) => <Text tabular>{decimalText(c.rateBps)}%</Text>,
              },
              {
                key: 'net',
                title: l('Commission', 'Comisión', 'Komisyon'),
                width: 138,
                align: 'right',
                render: (c) => <Text tabular>{money(c.reversed ? 0 : c.creditMinor)}</Text>,
              },
              {
                key: 'state',
                title: l('Status', 'Estado', 'Katayuan'),
                width: 106,
                render: (c) => (
                  <Text>{c.reversed ? l('Reversed', 'Revertida', 'Binawi') : l('Recorded', 'Registrada', 'Naitala')}</Text>
                ),
              },
            ]}
          />
        </>
      )}
      <MoreRows count={total} take={take} show={() => limit(take + 40)} />
      {edit && manage && (
        <SalesEditor
          s={s}
          edit={edit}
          today={today}
          close={() => show(undefined)}
          done={() => {
            show(undefined);
            notify(true);
          }}
        />
      )}
    </>,
  );
}

function SalesEditor({
  s,
  edit,
  today,
  close,
  done,
}: {
  s: SalesWorkspace;
  edit: Edit;
  today: DateKey;
  close: () => void;
  done: () => void;
}) {
  const l = useCopy(),
    backend = currentApi(),
    qc = useQueryClient();
  const plan = edit.kind === 'plan' ? edit.plan : undefined;
  const account = edit.kind === 'account' ? edit.account : undefined;
  const member = edit.kind === 'scope' ? edit.member : undefined;
  const credit = edit.kind === 'reverse' ? edit.credit : undefined;
  const [name, rename] = useState(plan?.name ?? ''),
    [rep, appoint] = useState(plan?.userId ?? '');
  const [from, begin] = useState<string>(plan?.from ?? today),
    [to, end] = useState<string>(plan?.to ?? addDays(today, 89));
  const [quota, setQuota] = useState(plan ? decimalText(plan.quotaMinor) : ''),
    [rate, setRate] = useState(plan ? decimalText(plan.rateBps) : '');
  const [chosen, assign] = useState(() => ({
    id: account?.planId ?? '',
    version: s.plans.find((p) => p.id === account?.planId)?.version ?? null,
  }));
  const [reason, explain] = useState(''),
    [confirm, agree] = useState(false);
  const receipt = useRef<{ body: string; key: string } | undefined>(undefined);
  const save = useMutation({
    networkMode: 'always',
    gcTime: 0,
    retry: false,
    mutationFn: async (input: SalesCommand) => {
      if (currentApi() !== backend) throw new Error('Workspace changed.');
      const body = JSON.stringify(input);
      if (receipt.current?.body !== body) receipt.current = { body, key: newIdempotencyKey() };
      return backend.salesChange(input, receipt.current.key);
    },
    onSuccess: async () => {
      if (currentApi() !== backend) return;
      await qc.invalidateQueries({ queryKey: keys.deals() });
      done();
    },
    onError: () => {
      void qc.invalidateQueries({ queryKey: keys.deals() });
    },
  });
  const cmd = (): SalesCommand | undefined => {
    if (edit.kind === 'plan' && isDateKey(from) && isDateKey(to))
      return {
        action: 'plan',
        id: plan?.id ?? null,
        version: plan?.version ?? 0,
        userId: rep || null,
        name,
        from,
        to,
        quotaMinor: decimalMinor(quota),
        rateBps: decimalMinor(rate),
      };
    if (account && chosen.id !== (account.planId ?? ''))
      return {
        action: 'account',
        id: account.id,
        version: account.version,
        planId: chosen.id || null,
        planVersion: chosen.version,
      };
    if (member && confirm) return { action: 'scope', id: member.id, version: member.version, limited: !member.limited };
    if (credit && !credit.reversed) return { action: 'reverse', id: credit.id, reason };
    return undefined;
  };
  const candidate = cmd();
  const valid = () => {
    try {
      return salesInput(candidate, 'validate');
    } catch {
      return undefined;
    }
  };
  const blocked = member?.limited && s.plans.some((p) => p.userId === member.id);
  const stale =
    (plan && s.plans.find((p) => p.id === plan.id)?.version !== plan.version) ||
    (account &&
      (s.accounts.find((a) => a.id === account.id)?.version !== account.version ||
        (chosen.id && s.plans.find((p) => p.id === chosen.id)?.version !== chosen.version))) ||
    (member && s.members.find((m) => m.id === member.id)?.version !== member.version) ||
    (credit && s.credits.find((c) => c.id === credit.id)?.reversed !== credit.reversed);
  const input = stale || blocked ? undefined : valid();
  const title =
    plan?.name ?? account?.name ?? member?.name ?? credit?.dealName ?? l('New territory', 'Nuevo territorio', 'Bagong teritoryo');
  const none = { id: '', label: l('Unassigned', 'Sin asignar', 'Walang nakatalaga') };
  const inactive = l('CRM off', 'Sin CRM', 'Walang CRM');
  const submit = credit
    ? l('Reverse commission', 'Revertir comisión', 'Bawiin ang komisyon')
    : member
      ? l('Save access limit', 'Guardar límite', 'I-save ang limitasyon')
      : account
        ? l('Save assignment', 'Guardar asignación', 'I-save ang pagtatalaga')
        : l('Save territory', 'Guardar territorio', 'I-save ang teritoryo');
  return (
    <RecordPanel title={title} close={close} busy={save.isPending}>
      {edit.kind === 'plan' && (
        <>
          <DeskField
            label={l('Territory name', 'Nombre del territorio', 'Pangalan ng teritoryo')}
            value={name}
            maxLength={80}
            onChangeText={rename}
          />
          <DeskSelect
            label={l('Representative', 'Representante', 'Kinatawan')}
            value={rep}
            onChange={appoint}
            options={[none, ...s.members.map((r) => ({ id: r.id, label: r.name, ...(!r.enabled ? { meta: inactive } : {}) }))]}
          />
          <Text variant="footnote" color="textSecondary">
            {l(
              'A representative with CRM access sees only assigned accounts. The dates below apply to commissions and quotas.',
              'Quien tenga CRM verá solo las cuentas asignadas. Las fechas se aplican a comisiones y cuotas.',
              'Nakatalagang account lang ang makikita ng may CRM. Para sa mga komisyon at quota ang mga petsa.',
            )}
          </Text>
          <View style={horizontal}>
            <View style={{ flexGrow: 1, flexBasis: 140 }}>
              <DeskField label={l('From', 'Desde', 'Mula')} maxLength={10} value={from} onChangeText={begin} />
            </View>
            <View style={{ flexGrow: 1, flexBasis: 140 }}>
              <DeskField label={l('Through', 'Hasta', 'Hanggang')} maxLength={10} value={to} onChangeText={end} />
            </View>
          </View>
          <View style={horizontal}>
            <View style={{ flexGrow: 1, flexBasis: 150 }}>
              <DeskField
                label={l('Quota · PHP', 'Cuota · PHP', 'Quota · PHP')}
                value={quota}
                onChangeText={setQuota}
                placeholder="100000.00"
                keyboardType="decimal-pad"
              />
            </View>
            <View style={{ flexGrow: 1, flexBasis: 150 }}>
              <DeskField
                label={l('Commission · %', 'Comisión · %', 'Komisyon · %')}
                value={rate}
                onChangeText={setRate}
                placeholder="2.50"
                keyboardType="decimal-pad"
              />
            </View>
          </View>
          {rep && s.members.find((m) => m.id === rep)?.enabled === false && (
            <Notice>
              {l(
                'CRM is off for this employee. Enable access in Organization when ready.',
                'Activa el acceso a CRM en Organización cuando corresponda.',
                'Walang CRM ang empleyado. I-enable ito sa Organisasyon kapag handa na.',
              )}
            </Notice>
          )}
          {name && from && to && quota && rate && !input && !stale && (
            <Notice error>
              {l(
                'Use 2–80 letters or numbers, up to 366 days, a positive quota and a rate of 0–100%.',
                'Usa de 2 a 80 caracteres, hasta 366 días, cuota positiva y tasa de 0–100%.',
                '2–80 karakter, hanggang 366 araw, positibong quota at rate na 0–100%.',
              )}
            </Notice>
          )}
        </>
      )}
      {account && (
        <>
          <DeskSelect
            label={l('Territory', 'Territorio', 'Teritoryo')}
            value={chosen.id}
            onChange={(id) => assign({ id, version: s.plans.find((p) => p.id === id)?.version ?? null })}
            options={[
              none,
              ...s.plans.map((p) => ({
                id: p.id,
                label: p.name,
                meta: s.members.find((m) => m.id === p.userId)?.name ?? none.label,
              })),
            ]}
          />
          <Notice>
            {l(
              'This changes who can see the entire account, including its past deals.',
              'Se modifica quién puede ver toda la cuenta, incluidas las ventas previas.',
              'Nagbabago kung sino ang makakakita ng buong account, kasama ang naunang benta.',
            )}
          </Notice>
        </>
      )}
      {member &&
        (blocked ? (
          <Notice>
            {l(
              'Reassign this person’s territories before restoring the full pipeline.',
              'Reasigna sus territorios antes de restaurar el acceso total.',
              'Ilipat muna ang mga teritoryo bago ibalik ang buong access.',
            )}
          </Notice>
        ) : (
          <CheckLine
            checked={confirm}
            onPress={() => agree(!confirm)}
            label={
              member.limited
                ? l(
                    'Allow all accounts when CRM is enabled',
                    'Permitir todas las cuentas con CRM',
                    'Payagan ang lahat ng account kapag may CRM',
                  )
                : l('Restrict to assigned accounts', 'Limitar a cuentas asignadas', 'Limitahan sa mga nakatalagang account')
            }
          />
        ))}
      {credit && (
        <>
          <Facts
            rows={[
              [l('Representative', 'Representante', 'Kinatawan'), credit.rep],
              [l('Original credit', 'Comisión original', 'Orihinal na komisyon'), money(credit.creditMinor)],
              [l('Rate', 'Tasa', 'Porsiyento'), decimalText(credit.rateBps) + '%'],
              [l('Territory', 'Territorio', 'Teritoryo'), credit.planName + ' · v' + credit.planVersion],
            ]}
          />
          {credit.reversed ? (
            <Notice>{credit.reason}</Notice>
          ) : (
            <DeskField
              label={l('Reversal reason', 'Motivo de reversión', 'Dahilan ng pagbawi')}
              value={reason}
              onChangeText={explain}
              maxLength={500}
              multiline
            />
          )}
        </>
      )}
      {stale ? (
        <Notice error>
          {l('This record changed. Reopen it.', 'El registro cambió. Vuelve a abrirlo.', 'Nagbago ang tala. Buksan muli.')}
        </Notice>
      ) : save.isError ? (
        <Notice error>
          {errorMessage(save.error, l('Check the details and try again.', 'Revisa los detalles.', 'Suriin ang detalye.'))}
        </Notice>
      ) : null}
      {!credit?.reversed && !blocked && (
        <Button
          title={submit}
          variant={credit ? 'destructive' : 'filled'}
          disabled={!input || save.isPending}
          loading={save.isPending}
          onPress={() => input && save.mutate(input)}
        />
      )}
    </RecordPanel>
  );
}
