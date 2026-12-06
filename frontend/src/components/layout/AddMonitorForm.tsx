import { useState, FormEvent } from 'react';
import { Plus } from 'lucide-react';
import { Input } from '@/components/ui/input';
import { Button } from '@/components/ui/button';
import { useAppStore } from '@/store/useAppStore';
import { normalizeTarget } from '@/lib/url';

export function AddMonitorForm() {
  const [value, setValue] = useState('');
  const [error, setError] = useState<string | null>(null);
  const addMonitor = useAppStore((s) => s.addMonitor);
  const startMonitor = useAppStore((s) => s.startMonitor);
  const monitors = useAppStore((s) => s.monitors);

  const handleSubmit = (e: FormEvent) => {
    e.preventDefault();
    setError(null);
    if (!value.trim()) {
      setError('Enter a domain or URL');
      return;
    }
    const enteredTargets = value.split(',').map((target) => target.trim()).filter(Boolean);
    const normalizedTargets = new Map<string, string>();
    try {
      for (const target of enteredTargets) {
        const normalized = normalizeTarget(target);
        if (!normalizedTargets.has(normalized)) normalizedTargets.set(normalized, target);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Invalid hostname or URL');
      return;
    }

    if (!normalizedTargets.size) {
      setError('Enter a domain or URL');
      return;
    }

    try {
      const existing = new Set(Object.values(monitors).map((monitor) => monitor.config.normalizedUrl));
      for (const [normalized, target] of normalizedTargets) {
        if (existing.has(normalized)) continue;
        const id = addMonitor(target);
        existing.add(normalized);
        startMonitor(id);
      }
      setValue('');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to add monitor');
    }
  };

  return (
    <form onSubmit={handleSubmit} className="flex w-full max-w-xl flex-col gap-2 sm:flex-row">
      <div className="relative flex-1">
        <Input
          placeholder="example.com, google.com, https://cloudflare.com"
          value={value}
          onChange={(e) => {
            setValue(e.target.value);
            setError(null);
          }}
          aria-label="Target hostname or URL"
          aria-invalid={!!error}
          className="h-10"
        />
        {error && (
          <p className="absolute -bottom-5 left-0 text-xs text-destructive" role="alert">
            {error}
          </p>
        )}
      </div>
      <Button type="submit" className="h-10 shrink-0">
        <Plus className="h-4 w-4" />
        Add monitor
      </Button>
    </form>
  );
}
