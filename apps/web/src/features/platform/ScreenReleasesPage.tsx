import type { ScreenRelease, ScreenStatus } from '@salon/shared';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { toastError } from '@/app/providers';
import { Badge, Card, CardHeader, ErrorState, InlineNotice, PageHeader, Skeleton } from '@/components/ui/display';
import { Switch } from '@/components/ui/form';
import { useConfirm } from '@/components/ui/overlay';
import { api } from '@/lib/api';

/**
 * The developer's release switch, for every salon at once. A screen that is off is "in development": only developers can
 * open it (also from inside a salon in support mode), the menu leaves it out for everyone else and, where the screen has
 * endpoints of its own, the API refuses them too. Switching it on delivers it. Per-salon, per-role hiding (on a salon's
 * page) still applies on top.
 */
export function Component() {
  const client = useQueryClient();
  const confirm = useConfirm();
  const q = useQuery({ queryKey: ['platform', 'screens'], queryFn: () => api.get<ScreenRelease[]>('/platform/screens') });
  const save = useMutation({
    mutationFn: (v: { screen: ScreenRelease; status: ScreenStatus }) => api.put(`/platform/screens/${v.screen.key}`, { status: v.status, note: null }),
    onSuccess: (_d, v) => {
      void client.invalidateQueries({ queryKey: ['platform', 'screens'] });
      toast.success(v.status === 'live' ? `${v.screen.label} is live for everyone` : `${v.screen.label} is back in development`);
    },
    onError: toastError,
  });

  async function change(screen: ScreenRelease, live: boolean) {
    const ok = live
      ? await confirm({ title: `Release “${screen.label}” to everyone?`, body: 'Every salon whose roles allow this screen will see it straight away.', confirmLabel: 'Make it live', cancelLabel: 'Not yet' })
      : await confirm({
          title: `Take “${screen.label}” back into development?`,
          body: `Owners and staff in every salon stop seeing it straight away${screen.apiEnforced ? ', and the data behind it stops answering for them' : ''}. You keep full access.`,
          confirmLabel: 'Take it back',
          cancelLabel: 'Keep it live',
          tone: 'danger',
        });
    if (ok) save.mutate({ screen, status: live ? 'live' : 'development' });
  }

  if (q.isLoading) return <Skeleton className="h-96" />;
  if (q.isError) return <ErrorState error={q.error} onRetry={() => void q.refetch()} />;
  const screens = q.data ?? [];
  const groups = [...new Set(screens.map((s) => s.group))];
  const liveCount = screens.filter((s) => s.status === 'live').length;
  return (
    <div className="space-y-5">
      <PageHeader title="Screen releases" description="Decide which screens salons can use. Developers always see every screen." />
      <InlineNotice tone="info" title={`${liveCount} live · ${screens.length - liveCount} in development`}>
        Switch a screen <strong>on</strong> to deliver it to every salon. Leave it <strong>off</strong> while you are still building or testing it: only developers can open it, from inside any salon in support mode.
      </InlineNotice>
      {groups.map((group) => (
        <Card key={group}>
          <CardHeader title={group} />
          <ul className="divide-y divide-line">
            {screens.filter((s) => s.group === group).map((s) => (
              <li key={s.key} className="py-3 first:pt-0 last:pb-0">
                <Switch
                  checked={s.status === 'live'}
                  disabled={save.isPending}
                  onCheckedChange={(on) => void change(s, on)}
                  label={<span className="flex flex-wrap items-center gap-2">{s.label}<Badge tone={s.status === 'live' ? 'success' : 'warning'}>{s.status === 'live' ? 'Live' : 'In development'}</Badge></span>}
                  description={[s.apiEnforced ? 'Its data is also blocked for salons while in development.' : null, s.note ? `Note: ${s.note}` : null].filter(Boolean).join(' ') || undefined}
                />
              </li>
            ))}
          </ul>
        </Card>
      ))}
    </div>
  );
}
