import { useQuery } from '@tanstack/react-query';
import { router, type Href } from 'expo-router';
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { View, Platform } from 'react-native';

import { personalNavigation } from '@/data/personalNavigation';
import { currentApi, keys } from '@/data/queries';
import type { SessionInfo } from '@/data/types';
import { hasTeamTab } from '@/data/workforce';
import { useTheme } from '@/design/theme';
import { useI18n, type MessageKey } from '@/i18n';
import { useCopy } from '@/i18n/copy';
import { Icon, type IconName } from './Icon';
import { Text } from './Text';
import { Touchable } from './Touchable';
import { DeskField, RecordPanel, matches } from './Workspace';

type PageLink = { path: string; label: MessageKey; icon: IconName };
type Option = { id: string; name: string; meta: string; icon: IconName; dest: Href };
export function WorkspaceSearch({ session, rail, pages }: { session: SessionInfo; rail: boolean; pages: PageLink[] }) {
  const { colors } = useTheme(),
    i = useI18n(),
    l = useCopy();
  const [open, show] = useState(false),
    [query, change] = useState(''),
    [cursor, highlight] = useState(0);
  const term = query.trim();
  const team = hasTeamTab(session.role);
  const title = l('Search workspace', 'Buscar en el espacio', 'Maghanap sa workspace');
  const hint = team
    ? l(
        'Employee, team, department or page',
        'Empleado, equipo, departamento o página',
        'Empleyado, koponan, departamento o pahina',
      )
    : l('Find a page', 'Buscar una página', 'Maghanap ng pahina');
  const backend = currentApi();
  const q = useQuery({
    queryKey: [...keys.all, 'find-reports', session.organization.id, session.user.id, session.role, term],
    enabled: open && team && term.length >= 2,
    gcTime: 0,
    staleTime: 0,
    retry: false,
    refetchOnWindowFocus: true,
    queryFn: async ({ signal }) => {
      await new Promise((resolve) => setTimeout(resolve, 175));
      if (signal.aborted || currentApi() !== backend) return [];
      const data = await backend.findReports(term);
      return signal.aborted || currentApi() !== backend ? [] : data;
    },
  });
  const links: Option[] = pages.map(({ path, icon, label }) => ({
    id: path,
    name: i.t(label),
    meta: '',
    icon,
    dest: path as Href,
  }));
  for (const id of ['attendance', 'team', 'people', 'reports', 'crm', 'admin'] as const) {
    if (session.modules.includes(id))
      links.push({ id, name: i.t(`module.${id}`), meta: '', icon: id as IconName, dest: ('/more/' + id) as Href });
  }
  const personal = personalNavigation[i.locale];
  links.push(
    { id: 'performance', name: l('Performance','Desempeño','Pagganap'), meta: '', icon: 'reports', dest: '/more/performance' as Href },
    { id: 'self', name: personal.profile, meta: '', icon: 'people', dest: '/more/my-profile' },
    { id: 'prefs', name: personal.settings, meta: '', icon: 'settings', dest: '/more/settings' },
  );
  const list: Option[] = links.filter((r) => matches(term, r.name)).slice(0, term ? 8 : 6);
  if (team && term.length >= 2 && q.data && !q.isError && !q.isFetching)
    list.push(
      ...q.data.map((p) => ({
        id: 'report-' + p.userId,
        name: p.name,
        icon: 'team' as const,
        meta: [p.title, p.team, p.department].filter(Boolean).join(' · '),
        dest: { pathname: '/my-team/[id]', params: { id: p.userId } } as Href,
      })),
    );
  // A fast Enter may precede the debounced team lookup. Cancel any pending
  // navigation as soon as the query, modal or signed-in account changes.
  const generation = useRef(0);
  useEffect(
    () => () => {
      generation.current++;
    },
    [],
  );
  const close = () => {
    generation.current++;
    show(false);
    change('');
    highlight(0);
  };
  const go = (option: Option) => {
    close();
    router.navigate(option.dest);
  };
  const selected = Math.min(cursor, Math.max(0, list.length - 1));
  useLayoutEffect(() => {
    if (Platform.OS !== 'web' || typeof window === 'undefined') return;
    const key = (e: KeyboardEvent) => {
      if (e.defaultPrevented || e.isComposing || e.altKey) return;
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
        if (!open && document.querySelector('[aria-modal="true"]')) return;
        e.preventDefault();
        if (open) close();
        else show(true);
      } else if (open) {
        if (e.key === 'Escape') {
          e.preventDefault();
          close();
        }
        if (!(e.target instanceof HTMLInputElement)) return;
        if (e.key === 'Enter' && !e.repeat) {
          e.preventDefault();
          if (list[selected]) go(list[selected]);
          else if (team && term.length >= 2 && q.isFetching) {
            const waiting = ++generation.current;
            void q.refetch({ cancelRefetch: false }).then((result) => {
              const first = result.data?.[0];
              if (!first || result.isError || generation.current !== waiting || currentApi() !== backend) return;
              close();
              router.navigate({ pathname: '/my-team/[id]', params: { id: first.userId } } as Href);
            });
          }
        }
        if ((e.key === 'ArrowDown' || e.key === 'ArrowUp') && list.length) {
          e.preventDefault();
          const next = (selected + (e.key === 'ArrowDown' ? 1 : -1) + list.length) % list.length;
          highlight(next);
          document.getElementById('workspace-hit-' + next)?.scrollIntoView({ block: 'nearest' });
        }
      }
    };
    window.addEventListener('keydown', key, true);
    return () => window.removeEventListener('keydown', key, true);
  });
  return (
    <>
      <Touchable
        accessibilityRole="button"
        accessibilityLabel={title}
        feedback="highlight"
        onPress={() => show(true)}
        style={{
          marginHorizontal: 12,
          marginBottom: 0,
          flexDirection: 'row',
          padding: 10,
          justifyContent: 'center',
          alignItems: 'center',
          gap: 8,
          borderRadius: 9,
          backgroundColor: 'rgba(255,255,255,0.09)',
        }}
      >
        <Icon name="search" size={18} color="#D8E4EF" />
        {!rail && (
          <>
            <Text variant="subhead" style={{ flex: 1, color: '#E5EEF9' }}>
              {i.t('list.search')}
            </Text>
            {Platform.OS === 'web' && (
              <Text variant="caption" style={{ color: '#C6D5E3' }}>
                {typeof navigator !== 'undefined' && /Mac/i.test(navigator.userAgent) ? '⌘ K' : 'Ctrl K'}
              </Text>
            )}
          </>
        )}
      </Touchable>
      {open && (
        <RecordPanel title={title} close={close}>
          <DeskField
            label={hint}
            autoFocus
            value={query}
            maxLength={64}
            autoCorrect={false}
            onChangeText={(s) => {
              generation.current++;
              change(s);
              highlight(0);
            }}
          />
          <View style={{ gap: 4 }}>
            {list.map((option, n) => (
              <Touchable
                key={option.id}
                nativeID={'workspace-hit-' + n}
                accessibilityRole="button"
                accessibilityLabel={[option.name, option.meta].filter(Boolean).join(', ')}
                accessibilityState={{ selected: n === selected }}
                onPress={() => go(option)}
                style={{
                  backgroundColor: n === selected ? colors.fill : 'transparent',
                  padding: 12,
                  flexDirection: 'row',
                  alignItems: 'center',
                  gap: 12,
                  borderRadius: 10,
                }}
              >
                <Icon name={option.icon} color={colors.primary} size={19} />
                <View style={{ gap: 2, flex: 1 }}>
                  <Text weight="600">{option.name}</Text>
                  {!!option.meta && (
                    <Text variant="footnote" color="textSecondary">
                      {option.meta}
                    </Text>
                  )}
                </View>
                <Icon name="chevron" size={14} color={colors.textTertiary} />
              </Touchable>
            ))}
            <Text color="textSecondary" variant="footnote" accessibilityLiveRegion="polite">
              {q.isFetching
                ? l('Searching…', 'Buscando…', 'Naghahanap…')
                : q.isError
                  ? l('Team search unavailable.', 'Búsqueda de equipo no disponible.', 'Hindi makapaghanap sa koponan.')
                  : !list.length
                    ? i.t('list.noMatches')
                    : team && term.length < 2
                      ? l(
                          'Type at least two characters to find reports.',
                          'Escriba dos caracteres para buscar empleados.',
                          'Mag-type ng dalawang character para maghanap ng empleyado.',
                        )
                      : q.data?.length === 12
                        ? l(
                            'Top 12 matches. Narrow your search for more.',
                            'Primeros 12 resultados. Acote su búsqueda.',
                            'Unang 12 tugma. Linawin ang paghahanap.',
                          )
                        : ''}
            </Text>
          </View>
        </RecordPanel>
      )}
    </>
  );
}
