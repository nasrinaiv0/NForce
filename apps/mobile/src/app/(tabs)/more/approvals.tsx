import { ApprovalQueue } from '@/components/ApprovalTable';
import { Screen } from '@/components/Screen';
import { keys, queryClient } from '@/data/queries';

export default function ApprovalsScreen() {
  return <Screen onRefresh={()=>queryClient.invalidateQueries({queryKey:keys.all})}>
    <ApprovalQueue/>
  </Screen>;
}
