import { Stack } from 'expo-router';
import { PlannerWorkspace } from '@/components/rosterPlanner';
import { useCopy } from '@/i18n/copy';

export default function PlannerRoute() {
  const tr = useCopy();
  return (
    <>
      <Stack.Screen options={{ title: tr('Workforce planner', 'Planificación de turnos', 'Pagpaplano ng mga shift') }} />
      <PlannerWorkspace />
    </>
  );
}
