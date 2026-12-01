import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, expect, it } from 'vitest';
import { EmployeeDiscountLabel } from './employee-discount-label';

afterEach(cleanup);

it('shows a free discount and the original price instead of zero-fold text', () => {
  render(<EmployeeDiscountLabel original={1000} percent={0} />);
  expect(screen.getByText('免费')).toBeInTheDocument();
  expect(screen.getByText('原价 ¥1,000')).toBeInTheDocument();
  expect(screen.queryByText('0 折')).not.toBeInTheDocument();
});

it('retains the existing paid discount label', () => {
  render(<EmployeeDiscountLabel original={1000} percent={80} />);
  expect(screen.getByText('8 折')).toBeInTheDocument();
});
