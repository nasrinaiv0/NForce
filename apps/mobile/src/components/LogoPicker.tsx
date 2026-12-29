import { Button } from './Button';
import { useI18n } from '@/i18n';
import { orgLabels } from '@/i18n/organization';

export function LogoPicker({ choose, error }: { choose: (uri: string) => void; error: () => void }) {
  const c = orgLabels[useI18n().locale];
  const open = () => {
    if (typeof document === 'undefined') return;
    const input = document.createElement('input');
    input.type = 'file';
    input.accept = 'image/png,image/jpeg';
    input.onchange = () => {
      const file = input.files?.[0];
      if (!file) return;
      if (!['image/png', 'image/jpeg'].includes(file.type) || file.size > 96 * 1024) return error();
      const reader = new FileReader();
      reader.onerror = error;
      reader.onload = () => {
        const uri = String(reader.result);
        const probe = document.createElement('img');
        probe.onerror = error;
        probe.onload = () => {
          if (probe.naturalWidth > 2048 || probe.naturalHeight > 2048 || !probe.naturalWidth || !probe.naturalHeight)
            return error();
          choose(uri);
        };
        probe.src = uri;
      };
      reader.readAsDataURL(file);
    };
    input.click();
  };
  return <Button title={c.upload} size="small" variant="tonal" onPress={open} />;
}
