'use client';

import { useQuery } from '@tanstack/react-query';
import { api } from '@/lib/api-client';
import { qk } from '@/lib/query-keys';
import type { DigitalEmployee, MarketEmployee } from '@/lib/types';
import { useAuthStore } from '@/lib/auth-store';
import { useEffect } from 'react';
import type { EmployeeDiscount } from 'shared/employee-discount.dto';

type EnterprisePrices = { enterpriseId?: string; discount: EmployeeDiscount | null; employees: MarketEmployee[] };

export function useEnterpriseMarketPrices(search = '', employeeId?: string, enabled = true) {
  const { token, hydrated, user, enterprise } = useAuthStore();
  const query = useQuery({
    queryKey: ['enterprise-market-prices', user?.id, enterprise?.id, search, employeeId],
    enabled: enabled && hydrated && Boolean(token && user && enterprise),
    staleTime: 0,
    refetchInterval: 60_000,
    queryFn: () => api.get<EnterprisePrices>(employeeId
      ? `/market/enterprise/employees/${encodeURIComponent(employeeId)}`
      : `/market/enterprise/employees${search ? `?search=${encodeURIComponent(search)}` : ''}`),
  });
  const valid = enabled && hydrated && Boolean(token && user && enterprise);
  const data = valid && query.data?.enterpriseId === enterprise?.id ? query.data : undefined;
  const { refetch } = query;
  useEffect(() => {
    if (!data?.discount) return;
    const boundary = [data.discount.startsAt, data.discount.endsAt].map(Date.parse)
      .find(time => time > Date.now());
    if (boundary === undefined) return;
    const delay = boundary - Date.now();
    if (delay > 2_147_483_647) return;
    const timer = setTimeout(() => void refetch(), delay + 10);
    return () => clearTimeout(timer);
  }, [data?.discount, refetch]);
  return { ...query, data, required: valid };
}

export function useEmployees(status?: string) {
  const params = status ? { status } : {};
  return useQuery({
    queryKey: qk.employees(params),
    queryFn: () => {
      const qs = status ? `?status=${encodeURIComponent(status)}` : '';
      return api.get<DigitalEmployee[]>(`/digital-employees${qs}`);
    },
  });
}

export function usePublishedEmployees() {
  return useEmployees('APPROVED');
}

export function useEmployee(id: string | undefined) {
  return useQuery({
    queryKey: qk.employee(id ?? ''),
    queryFn: () => api.get<DigitalEmployee>(`/digital-employees/${id}`),
    enabled: !!id,
  });
}

// ── 人才市场（公开，无需登录）─────────────────────────────────────────────────

/**
 * 市场列表。走 /market/employees —— 公开接口，访客也能读。
 *
 * 不要在市场页改用 usePublishedEmployees()：那走 /digital-employees，
 * 挂着 JwtAuthGuard，访客会拿 401 而页面永远停在加载态。
 *
 * 返回的是投影后的字段，没有 systemPrompt / modelId / maxSteps。
 */
export function useMarketEmployees(search?: string, enabled = true) {
  const q = search?.trim() ?? '';
  return useQuery({
    queryKey: qk.marketEmployees(q),
    enabled,
    queryFn: () => {
      const qs = q ? `?search=${encodeURIComponent(q)}` : '';
      return api.get<MarketEmployee[]>(`/market/employees${qs}`);
    },
  });
}

/** 市场员工详情。未上架的返回 404。 */
export function useMarketEmployee(id: string | undefined, enabled = true) {
  return useQuery({
    queryKey: qk.marketEmployee(id ?? ''),
    queryFn: () => api.get<MarketEmployee>(`/market/employees/${id}`),
    enabled: !!id && enabled,
  });
}
