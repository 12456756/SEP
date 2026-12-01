'use client';

import { useState } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { api } from '@/lib/api-client';
import { EMPLOYEE_DISCOUNT_OPTIONS, UpdateEmployeeDiscountSchema, type EmployeeDiscount } from 'shared/employee-discount.dto';

function localDateTime(date: Date) {
  return new Date(date.getTime() - date.getTimezoneOffset() * 60_000).toISOString().slice(0, 16);
}

export function EmployeeDiscountDialog({ enterprise, onClose }: {
  enterprise: { id: string; name: string; employeeDiscount?: EmployeeDiscount | null };
  onClose: () => void;
}) {
  const current = enterprise.employeeDiscount;
  const [percent, setPercent] = useState(String(current?.percent ?? 80));
  const [startsAt, setStartsAt] = useState(() => localDateTime(current ? new Date(current.startsAt) : new Date()));
  const [endsAt, setEndsAt] = useState(() => localDateTime(current ? new Date(current.endsAt) : new Date(Date.now() + 30 * 86_400_000)));
  const [error, setError] = useState('');
  const queryClient = useQueryClient();
  const save = useMutation({
    mutationFn: (discount: EmployeeDiscount | null) => api.patch(`/admin/enterprises/${encodeURIComponent(enterprise.id)}/employee-discount`, { discount }),
    onSuccess: async () => {
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: ['admin', 'enterprises'] }),
        queryClient.invalidateQueries({ queryKey: ['enterprise-market-prices'] }),
        queryClient.invalidateQueries({ queryKey: ['cart'] }),
      ]);
      toast.success('企业折扣已更新');
      onClose();
    },
    onError: error => setError(error.message),
  });

  function submit() {
    const start = new Date(startsAt);
    const end = new Date(endsAt);
    const result = UpdateEmployeeDiscountSchema.safeParse({ discount: {
      percent: Number(percent),
      startsAt: Number.isFinite(start.getTime()) ? start.toISOString() : '',
      endsAt: Number.isFinite(end.getTime()) ? end.toISOString() : '',
    } });
    if (!result.success) {
      setError(Number.isFinite(start.getTime()) && Number.isFinite(end.getTime())
        ? result.error.issues[0].message : '请选择生效和到期时间');
      return;
    }
    setError('');
    save.mutate(result.data.discount);
  }

  return (
    <Dialog open onOpenChange={open => { if (!open && !save.isPending) onClose(); }}>
      <DialogContent className="w-[calc(100%_-_2rem)] max-w-md">
        <DialogHeader>
          <DialogTitle>设置员工折扣</DialogTitle>
          <DialogDescription>{enterprise.name}：仅适用于企业从未订阅过的员工，续订或重新订阅按原价。</DialogDescription>
        </DialogHeader>
        <form className="space-y-4" onSubmit={event => { event.preventDefault(); submit(); }}>
          <div className="space-y-1">
            <label htmlFor="employee-discount-percent">订阅折扣</label>
            <Select value={percent} onValueChange={setPercent} disabled={save.isPending}>
              <SelectTrigger id="employee-discount-percent"><SelectValue /></SelectTrigger>
              <SelectContent>
                {[...EMPLOYEE_DISCOUNT_OPTIONS].reverse().map(value => (
                  <SelectItem key={value} value={String(value)}>{value === 0 ? '免费' : `${value / 10} 折`}</SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
          <div className="space-y-1">
            <label htmlFor="employee-discount-start">生效时间（本地时间）</label>
            <Input id="employee-discount-start" type="datetime-local" required value={startsAt} onChange={event => setStartsAt(event.target.value)} disabled={save.isPending} />
          </div>
          <div className="space-y-1">
            <label htmlFor="employee-discount-end">到期时间（本地时间）</label>
            <Input id="employee-discount-end" type="datetime-local" required value={endsAt} onChange={event => setEndsAt(event.target.value)} disabled={save.isPending} />
          </div>
          {error && <p className="text-sm text-danger" role="alert">{error}</p>}
          <DialogFooter className="gap-2">
            {current && <Button type="button" variant="outline" disabled={save.isPending} onClick={() => save.mutate(null)}>取消折扣</Button>}
            <Button type="submit" disabled={save.isPending}>{save.isPending ? '保存中…' : '保存'}</Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
