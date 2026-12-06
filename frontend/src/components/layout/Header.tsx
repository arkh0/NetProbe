import { Activity, Moon, Sun, Monitor, Smartphone } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { useAppStore } from '@/store/useAppStore';
import type { ThemeMode } from '@/types';
import { useEffect } from 'react';

const themes: { value: ThemeMode; icon: typeof Moon; label: string }[] = [
  { value: 'dark', icon: Moon, label: 'Dark' },
  { value: 'light', icon: Sun, label: 'Light' },
  { value: 'oled', icon: Smartphone, label: 'OLED' },
  { value: 'system', icon: Monitor, label: 'System' },
];

export function Header() {
  const { settings, setTheme } = useAppStore();

  useEffect(() => {
    const root = document.documentElement;
    root.classList.remove('dark', 'oled', 'light');
    let theme = settings.theme;
    if (theme === 'system') {
      theme = window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
    }
    if (theme === 'dark') root.classList.add('dark');
    else if (theme === 'oled') root.classList.add('oled', 'dark');
    else root.classList.remove('dark', 'oled');
  }, [settings.theme]);

  return (
    <header className="sticky top-0 z-40 border-b border-border/50 bg-background/80 backdrop-blur-xl">
      <div className="mx-auto flex h-14 max-w-7xl items-center justify-between px-4">
        <div className="flex items-center gap-2">
          <div className="flex h-8 w-8 items-center justify-center rounded-lg bg-primary/20">
            <Activity className="h-5 w-5 text-primary" />
          </div>
          <div>
            <h1 className="text-lg font-semibold tracking-tight">NetProbe</h1>
          </div>
        </div>
        <div className="flex items-center gap-1">
          {themes.map(({ value, icon: Icon, label }) => (
            <Button
              key={value}
              size="icon"
              variant={settings.theme === value ? 'secondary' : 'ghost'}
              onClick={() => setTheme(value)}
              aria-label={label}
              title={label}
            >
              <Icon className="h-4 w-4" />
            </Button>
          ))}
        </div>
      </div>
    </header>
  );
}
