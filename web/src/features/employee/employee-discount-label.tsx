export function EmployeeDiscountLabel({ original, percent }: { original?: string | number; percent?: number }) {
  if (original == null || percent == null) return null;
  return (
    <span className="inline-flex flex-wrap items-center gap-x-2 text-xs text-fg-muted">
      <span className="line-through">原价 ¥{Number(original).toLocaleString('zh-CN')}</span>
      <span>{percent === 0 ? '免费' : `${percent / 10} 折`}</span>
    </span>
  );
}
