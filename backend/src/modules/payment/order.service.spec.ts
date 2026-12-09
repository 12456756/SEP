import { Test, TestingModule } from "@nestjs/testing";
import { OrderService } from "./order.service";
import { PrismaService } from "../../prisma/prisma.service";
import { SubscriptionFulfillmentService } from "../subscription-fulfillment/subscription-fulfillment.service";
import { EmployeeBundleService } from "../employee-bundle/employee-bundle.service";
import { BadRequestException, ConflictException, NotFoundException } from "@nestjs/common";
import { Decimal } from "@prisma/client/runtime/library";
import { PaymentService } from './payment.service';
import { WalletService } from '../wallet/wallet.service';
import { CartService } from '../cart/cart.service';
import { DigitalEmployeeService } from '../digital-employee/digital-employee.service';

describe("OrderService", () => {
  let service: OrderService;
  let prisma: any;
  let creditService: any;
  let bundleService: any;

  beforeEach(async () => {
    prisma = {
      enterprise: { findUnique: jest.fn().mockResolvedValue(null) },
      $queryRaw: jest.fn().mockResolvedValue([{ status: 'ACTIVE' }]),
      cartItem: {
        findMany: jest.fn(),
        deleteMany: jest.fn(),
      },
      order: {
        create: jest.fn(({ data }) => Promise.resolve(data)),
        findMany: jest.fn(),
        count: jest.fn(),
        findUnique: jest.fn(),
        update: jest.fn(),
      },
      subscription: {
        findMany: jest.fn().mockResolvedValue([]),
        findUnique: jest.fn(),
        create: jest.fn().mockResolvedValue({ id: "sub-1" }),
        update: jest.fn().mockResolvedValue({ id: "sub-1" }),
      },
      subscriptionCredit: {
        findUnique: jest.fn().mockResolvedValue(null),
        create: jest.fn((a: any) => Promise.resolve({ id: "credit-1", ...a.data })),
        update: jest.fn((a: any) => Promise.resolve({ id: a.where.id, ...a.data })),
      },
      enterpriseMember: {
        findUnique: jest.fn().mockResolvedValue({
          id: "mem-admin",
          role: "ENTERPRISE_ADMIN",
        }),
      },
      employeeGrant: {
        findFirst: jest.fn().mockResolvedValue(null),
        create: jest.fn(),
        update: jest.fn(),
      },
      digitalEmployee: {
        findUnique: jest.fn(),
      },
      $transaction: jest.fn((callback) => callback(prisma)),
    };

    creditService = {
      // 「员工级配置 > 系统默认值」的解析；这里直接回落员工级配置
      resolveGrantAmountCNY: jest.fn(async (override: unknown) =>
        override === null || override === undefined ? 0 : Number(override),
      ),
      grantSubscriptionCredit: jest.fn(async (tx: any, params: any) =>
        tx.subscriptionCredit.create({ data: params }),
      ),
      expireSubscriptionCredit: jest.fn(),
    };
    bundleService = {
      getForPurchase: jest.fn(),
      resolveGiftCNY: jest.fn(async (item: any) => item.includedComputeCNY?.toNumber() ?? 20),
    };

    const module: TestingModule = await Test.createTestingModule({
      providers: [
        OrderService,
        { provide: PrismaService, useValue: prisma },
        { provide: EmployeeBundleService, useValue: bundleService },
        // 用真实履约服务：建订阅、自动授权、发赠送额度都是它的职责，
        // mock 掉就等于不测「支付成功后企业到底拿到了什么」
        {
          provide: SubscriptionFulfillmentService,
          useFactory: () =>
            new SubscriptionFulfillmentService(prisma as any, creditService as any),
        },
      ],
    }).compile();

    service = module.get<OrderService>(OrderService);
  });

  describe("createFromCart", () => {
    it('stores a final zero price for a free discount while retaining the listed price and expiry', async () => {
      const rule = { employeeDiscountPercent: 0, employeeDiscountStartsAt: new Date(Date.now() - 60_000),
        employeeDiscountEndsAt: new Date(Date.now() + 60_000) };
      prisma.enterprise.findUnique.mockResolvedValue(rule);
      prisma.cartItem.findMany.mockResolvedValue([{
        employeeId: 'emp-1', periodMonths: 12,
        employee: { name: 'Employee', status: 'APPROVED', annualPriceCNY: new Decimal(1000) },
      }]);
      await service.createFromCart('ent-1', 'user-1', undefined, 0);
      const { data } = prisma.order.create.mock.calls[0][0];
      expect(data.totalAmount.toFixed(2)).toBe('0.00');
      expect(data.employeePriceExpiresAt).toEqual(rule.employeeDiscountEndsAt);
      expect(data.items.create[0]).toMatchObject({ employeeDiscountPercent: 0 });
      expect(data.items.create[0].originalAnnualPriceCNY.toFixed(2)).toBe('1000.00');
      expect(data.items.create[0].purchaseAmountCNY.toFixed(2)).toBe('0.00');
    });

    it('freezes the discounted line amount and rejects checkout when the discount expires', async () => {
      const rule = {
        employeeDiscountPercent: 80,
        employeeDiscountStartsAt: new Date(Date.now() - 60_000),
        employeeDiscountEndsAt: new Date(Date.now() + 60_000),
      };
      prisma.enterprise.findUnique.mockResolvedValueOnce(rule).mockResolvedValueOnce({
        ...rule, employeeDiscountEndsAt: new Date(Date.now() - 1),
      });
      prisma.cartItem.findMany.mockResolvedValue([{
        employeeId: 'emp-1', periodMonths: 12,
        employee: { name: 'Employee', status: 'APPROVED', annualPriceCNY: new Decimal(1000) },
      }]);
      prisma.order.create.mockImplementation(({ data }) => data);
      await service.createFromCart('ent-1', 'user-1', undefined, 800);
      const { data } = prisma.order.create.mock.calls[0][0];
      expect(data.totalAmount.toFixed(2)).toBe('800.00');
      expect(data.employeePriceExpiresAt).toEqual(rule.employeeDiscountEndsAt);
      expect(data.items.create[0].originalAnnualPriceCNY.toFixed(2)).toBe('1000.00');
      expect(data.items.create[0].purchaseAmountCNY.toFixed(2)).toBe('800.00');
      await expect(service.createFromCart('ent-1', 'user-1', undefined, 800))
        .rejects.toMatchObject({ response: { code: 'EMPLOYEE_PRICE_CHANGED', currentAmountCNY: '1000.00' } });
      expect(prisma.order.create).toHaveBeenCalledTimes(1);
    });
    it.each([[0, 0], [0, 120]])('keeps free items in a cart with annual prices %s and %s', async (first, second) => {
      prisma.cartItem.findMany.mockResolvedValue([first, second].map((price, index) => ({
        employeeId: `emp-${index}`, periodMonths: 12,
        employee: { id: `emp-${index}`, name: `Employee ${index}`, status: 'APPROVED', annualPriceCNY: new Decimal(price), includedComputeCNY: new Decimal(0) },
      })));
      await service.createFromCart('ent-1', 'user-1');
      const { data } = prisma.order.create.mock.calls[0][0];
      expect(data.totalAmount.toNumber()).toBe(first + second);
      expect(data.items.create[0].unitPrice.toNumber()).toBe(0);
      expect(data.items.create).toHaveLength(2);
    });

    it.each([null, new Decimal(-1)])('rejects unpriced or negative cart items: %s', async (annualPriceCNY) => {
      prisma.cartItem.findMany.mockResolvedValue([{
        employeeId: 'emp-1', periodMonths: 12,
        employee: { name: 'Employee', status: 'APPROVED', annualPriceCNY },
      }]);
      await expect(service.createFromCart('ent-1', 'user-1')).rejects.toThrow('未设置有效价格');
      expect(prisma.order.create).not.toHaveBeenCalled();
    });
    it("购物车为空应拒绝", async () => {
      prisma.cartItem.findMany.mockResolvedValue([]);

      await expect(service.createFromCart("ent-1", "user-1")).rejects.toThrow(
        BadRequestException,
      );
    });

    it("购物车中存在未审核员工应拒绝", async () => {
      prisma.cartItem.findMany.mockResolvedValue([
        {
          employeeId: "emp-1",
          periodMonths: 12,
          employee: {
            id: "emp-1",
            name: "销售助手",
            annualPriceCNY: new Decimal(5000),
            includedComputeCNY: new Decimal(1000),
            status: "DRAFT",
          },
        },
      ]);

      await expect(service.createFromCart("ent-1", "user-1")).rejects.toThrow(
        BadRequestException,
      );
    });

    it("应正确创建订单并计算金额", async () => {
      prisma.cartItem.findMany.mockResolvedValue([
        {
          enterpriseId: "ent-1",
          employeeId: "emp-1",
          periodMonths: 12,
          employee: {
            id: "emp-1",
            name: "销售助手",
            annualPriceCNY: new Decimal(5000),
            includedComputeCNY: new Decimal(1000),
            status: "APPROVED",
          },
        },
      ]);

      prisma.order.create.mockResolvedValue({
        id: "order-1",
        orderNo: "20260811120000123456",
        totalAmount: new Decimal(5000),
      });

      const result = await service.createFromCart("ent-1", "user-1");

      expect(prisma.order.create).toHaveBeenCalledWith({
        data: expect.objectContaining({
          enterpriseId: "ent-1",
          createdBy: "user-1",
          status: "PENDING",
          totalAmount: expect.any(Decimal),
          items: {
            create: [
              expect.objectContaining({
                employeeId: "emp-1",
                employeeName: "销售助手",
                unitPrice: expect.any(Decimal),
                periodMonths: 12,
                quantity: 1,
              }),
            ],
          },
        }),
        include: expect.any(Object),
      });

      expect(result.id).toBe("order-1");
    });

    it("总金额不再乘数量 —— 一员工一份，只按周期折算", async () => {
      prisma.cartItem.findMany.mockResolvedValue([
        {
          enterpriseId: "ent-1",
          employeeId: "emp-1",
          periodMonths: 6,
          employee: {
            id: "emp-1",
            name: "销售助手",
            annualPriceCNY: new Decimal(5000),
            includedComputeCNY: new Decimal(1000),
            status: "APPROVED",
          },
        },
      ]);
      prisma.order.create.mockResolvedValue({ id: "order-1" });

      await service.createFromCart("ent-1", "user-1");

      const data = prisma.order.create.mock.calls[0][0].data;
      // 5000 * (6/12) = 2500
      expect(data.totalAmount.toString()).toBe("2500");
      // 赠送算力取单份，不随周期或数量放大
      expect(data.items.create[0].includedComputeCNY.toString()).toBe("1000");
    });
  });

  describe("findOne", () => {
    it("订单不存在应返回 404", async () => {
      prisma.order.findUnique.mockResolvedValue(null);

      await expect(service.findOne("order-999", "ent-1")).rejects.toThrow(
        NotFoundException,
      );
    });

    it("跨租户访问应返回 404", async () => {
      prisma.order.findUnique.mockResolvedValue({
        id: "order-1",
        enterpriseId: "ent-other",
      });

      await expect(service.findOne("order-1", "ent-1")).rejects.toThrow(
        NotFoundException,
      );
    });

    it("应成功返回订单详情", async () => {
      const mockOrder = {
        id: "order-1",
        enterpriseId: "ent-1",
        orderNo: "20260811120000123456",
        totalAmount: new Decimal(10000),
      };

      prisma.order.findUnique.mockResolvedValue(mockOrder);

      const result = await service.findOne("order-1", "ent-1");

      expect(result).toEqual(mockOrder);
    });
  });

  describe('free order fulfillment', () => {
    it('does not extend or grant credits again when another free order already activated the employee', async () => {
      const order = {
        id: 'order-free', orderNo: 'FREE1', enterpriseId: 'ent-1', createdBy: 'user-1', status: 'PENDING',
        items: [{ id: 'item-free', employeeId: 'emp-1', employeeName: 'Free', unitPrice: new Decimal(0), periodMonths: 12, includedComputeCNY: new Decimal(10) }],
      };
      prisma.order.findUnique.mockResolvedValue(order);
      prisma.order.update.mockResolvedValue({ ...order, status: 'PAID' });
      prisma.subscription.findUnique.mockResolvedValue({ id: 'existing', status: 'ACTIVE' });
      prisma.orderItem = { update: jest.fn() };
      prisma.cartItem.deleteMany.mockResolvedValue({ count: 0 });
      await expect(service.fulfill('order-free', 'FREE:FREE1', 'BALANCE')).rejects.toThrow('已订阅该免费员工，无需重复开通');
      expect(prisma.subscription.create).not.toHaveBeenCalled();
      expect(prisma.subscription.update).not.toHaveBeenCalled();
      expect(creditService.grantSubscriptionCredit).not.toHaveBeenCalled();
      expect(prisma.orderItem.update).not.toHaveBeenCalled();
    });

    it('moves the unique order association when reactivating a terminated free subscription', async () => {
      const order = {
        id: 'new-free-order', orderNo: 'FREE2', enterpriseId: 'ent-1', createdBy: 'user-1', status: 'PENDING',
        items: [{ id: 'new-free-item', employeeId: 'emp-1', employeeName: 'Free', unitPrice: new Decimal(0), periodMonths: 12, includedComputeCNY: new Decimal(0) }],
      };
      prisma.order.findUnique.mockResolvedValue(order);
      prisma.subscription.findUnique.mockResolvedValue({ id: 'existing', status: 'TERMINATED' });
      prisma.subscription.update.mockResolvedValue({ id: 'existing' });
      prisma.digitalEmployee.findUnique.mockResolvedValue({ id: 'emp-1', version: '1.0.0' });
      prisma.orderItem = { update: jest.fn(), updateMany: jest.fn() };
      prisma.cartItem.deleteMany.mockResolvedValue({ count: 0 });
      await service.fulfill('new-free-order', 'FREE:FREE2', 'BALANCE');
      expect(prisma.orderItem.updateMany).toHaveBeenCalledWith({ where: { fulfilledSubscriptionId: 'existing' }, data: { fulfilledSubscriptionId: null } });
      expect(prisma.orderItem.update).toHaveBeenCalledWith({ where: { id: 'new-free-item' }, data: { fulfilledSubscriptionId: 'existing' } });
    });
  });

  describe("createDirect", () => {
    const approvedEmployee = {
      id: "emp-1",
      name: "销售助手",
      avatar: null,
      description: "描述",
      annualPriceCNY: new Decimal(5000),
      includedComputeCNY: new Decimal(1000),
      status: "APPROVED",
    };

    it('creates a zero-total direct order for an eligible free discount', async () => {
      prisma.enterprise.findUnique.mockResolvedValue({ employeeDiscountPercent: 0,
        employeeDiscountStartsAt: new Date(Date.now() - 60_000), employeeDiscountEndsAt: new Date(Date.now() + 60_000) });
      prisma.digitalEmployee.findUnique.mockResolvedValue(approvedEmployee);
      prisma.subscription.findUnique.mockResolvedValue(null);
      await service.createDirect('ent-1', 'user-1', { employeeId: 'emp-1', periodMonths: 12, expectedAmountCNY: 0 });
      const { data } = prisma.order.create.mock.calls[0][0];
      expect(data.totalAmount.toNumber()).toBe(0);
      expect(data.items.create[0].employeeDiscountPercent).toBe(0);
      expect(data.items.create[0].purchaseAmountCNY.toNumber()).toBe(0);
      expect(data.items.create[0].originalAnnualPriceCNY.toNumber()).toBe(5000);
    });

    it('allows an explicitly zero-priced employee and keeps a zero order snapshot', async () => {
      prisma.digitalEmployee.findUnique.mockResolvedValue({ ...approvedEmployee, annualPriceCNY: new Decimal(0) });
      prisma.subscription.findUnique.mockResolvedValue(null);
      prisma.order.create.mockResolvedValue({ id: 'free-order' });
      await service.createDirect('ent-1', 'user-1', { employeeId: 'emp-1', periodMonths: 12 });
      expect(prisma.order.create).toHaveBeenCalledWith(expect.objectContaining({
        data: expect.objectContaining({ totalAmount: new Decimal(0), items: { create: [expect.objectContaining({ unitPrice: new Decimal(0) })] } }),
      }));
    });

    it.each([null, new Decimal(-1)])('rejects an unset or negative annual price: %s', async (annualPriceCNY) => {
      prisma.digitalEmployee.findUnique.mockResolvedValue({ ...approvedEmployee, annualPriceCNY });
      prisma.subscription.findUnique.mockResolvedValue(null);
      await expect(service.createDirect('ent-1', 'user-1', { employeeId: 'emp-1', periodMonths: 12 }))
        .rejects.toThrow('员工未设置有效价格，无法订阅');
      expect(prisma.order.create).not.toHaveBeenCalled();
    });

    it("应创建不依赖购物车的直接订单并按周期折算金额", async () => {
      prisma.digitalEmployee.findUnique.mockResolvedValue(approvedEmployee);
      prisma.subscription.findUnique.mockResolvedValue(null);
      prisma.order.create.mockResolvedValue({ id: "order-1" });

      await service.createDirect("ent-1", "user-1", {
        employeeId: "emp-1",
        periodMonths: 6,
      });

      expect(prisma.cartItem.findMany).not.toHaveBeenCalled();
      expect(prisma.order.create).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            enterpriseId: "ent-1",
            createdBy: "user-1",
            totalAmount: new Decimal(2500),
            items: {
              create: [
                expect.objectContaining({
                  employeeId: "emp-1",
                  periodMonths: 6,
                  unitPrice: new Decimal(5000),
                }),
              ],
            },
          }),
        }),
      );
    });

    it("已存在 ACTIVE 订阅时应拒绝重复下单", async () => {
      prisma.digitalEmployee.findUnique.mockResolvedValue(approvedEmployee);
      prisma.subscription.findUnique.mockResolvedValue({ status: "ACTIVE" });

      await expect(
        service.createDirect("ent-1", "user-1", {
          employeeId: "emp-1",
          periodMonths: 12,
        }),
      ).rejects.toThrow(BadRequestException);
      expect(prisma.order.create).not.toHaveBeenCalled();
    });

    it("未审核员工应拒绝下单", async () => {
      prisma.digitalEmployee.findUnique.mockResolvedValue({
        ...approvedEmployee,
        status: "DRAFT",
      });

      await expect(
        service.createDirect("ent-1", "user-1", {
          employeeId: "emp-1",
          periodMonths: 12,
        }),
      ).rejects.toThrow(BadRequestException);
    });
  });

  describe('discounted purchase amounts across services', () => {
    const cases = [
      { route: 'direct', percent: 80, listed: 1000, months: 12, expected: 800 },
      { route: 'direct', percent: 10, listed: 1000, months: 12, expected: 100 },
      { route: 'direct', percent: 0, listed: 1000, months: 12, expected: 0 },
      { route: 'cart', percent: 85, listed: 99.99, months: 3, expected: 21.25 },
      { route: 'cart', percent: 80, listed: 1000, months: 12, expected: 800 },
      { route: 'cart', percent: 0, listed: 1000, months: 12, expected: 0 },
    ];

    async function prepare(input: typeof cases[number]) {
      const employee = { id: 'emp-1', name: 'Employee', status: 'APPROVED', version: '1',
        annualPriceCNY: new Decimal(input.listed), includedComputeCNY: new Decimal(0) };
      prisma.enterprise.findUnique.mockResolvedValue({ employeeDiscountPercent: input.percent,
        employeeDiscountStartsAt: new Date(Date.now() - 60_000), employeeDiscountEndsAt: new Date(Date.now() + 60_000) });
      prisma.digitalEmployee.findUnique.mockResolvedValue(employee);
      prisma.subscription.findUnique.mockResolvedValue(null);
      prisma.cartItem.findMany.mockResolvedValue([{ employeeId: employee.id, employee, periodMonths: input.months }]);
      prisma.cartItem.deleteMany.mockResolvedValue({ count: 1 });
      prisma.order.create.mockImplementation(({ data }) => ({ ...data, id: 'discount-order',
        items: data.items.create.map((item: object) => ({ ...item, id: 'discount-item', employee })) }));
      const market = await DigitalEmployeeService.prototype.withEnterprisePrices.call({ prisma }, 'ent-1', [employee]);
      const cart = await new CartService(prisma, new SubscriptionFulfillmentService(prisma, creditService)).getCart('ent-1');
      const expected = input.route === 'cart' ? cart.totalAmount : market.employees[0].annualPriceCNY.toNumber();
      const order = input.route === 'cart'
        ? await service.createFromCart('ent-1', 'user-1', undefined, expected)
        : await service.createDirect('ent-1', 'user-1', { employeeId: employee.id, periodMonths: input.months, expectedAmountCNY: expected });
      prisma.order.findUnique.mockImplementation(async () => order);
      prisma.order.update.mockImplementation(async ({ data }) => Object.assign(order, data));
      return { order, market, cart };
    }

    it.each(cases)('charges the exact discounted amount through $route: $percent% of $listed for $months months', async input => {
      const { order, market, cart } = await prepare(input);
      let balance = new Decimal(2000);
      prisma.enterpriseWallet = {
        findUnique: jest.fn(async () => ({ id: 'wallet-1', balance, computeReservedCNY: new Decimal(0), version: 1 })),
        updateMany: jest.fn(async ({ data }) => { balance = data.balance; return { count: 1 }; }),
      };
      prisma.walletTransaction = { create: jest.fn(async ({ data }) => ({ ...data, id: 'wallet-transaction' })) };
      const wallet = new WalletService(prisma);
      const payment = new PaymentService(prisma, {} as never, service, {} as never, {} as never, wallet, {} as never);
      expect(order.totalAmount.toNumber()).toBe(input.expected);
      expect(order.items[0].purchaseAmountCNY.toNumber()).toBe(input.expected);
      expect(market.employees[0].employeeDiscountPercent).toBe(input.percent);
      expect(cart.totalAmount).toBe(input.expected);
      // Payment must use the frozen order, even if the listed employee price changes later.
      prisma.digitalEmployee.findUnique.mockResolvedValue({ ...order.items[0].employee, annualPriceCNY: new Decimal(3000) });
      const result = await payment.payOrderWithBalance(order.id, 'ent-1');
      expect(result.status).toBe('PAID');
      expect(balance.toNumber()).toBe(2000 - input.expected);
      expect(prisma.subscription.create).toHaveBeenCalledWith(expect.objectContaining({
        data: expect.objectContaining({ purchaseAmountCNY: input.expected }),
      }));
      if (input.expected === 0) {
        expect(prisma.walletTransaction.create).not.toHaveBeenCalled();
        expect(prisma.enterpriseWallet.updateMany).not.toHaveBeenCalled();
      } else {
        expect(prisma.walletTransaction.create).toHaveBeenCalledTimes(1);
        const { data } = prisma.walletTransaction.create.mock.calls[0][0];
        expect(data.amount.toNumber()).toBe(-input.expected);
        expect(data.balanceBefore.toNumber()).toBe(2000);
        expect(data.balanceAfter.toNumber()).toBe(2000 - input.expected);
        expect(data.relatedId).toBe(order.id);
      }
      await expect(payment.payOrderWithBalance(order.id, 'ent-1')).rejects.toThrow('无法支付');
      expect(balance.toNumber()).toBe(2000 - input.expected);
      expect(prisma.walletTransaction.create).toHaveBeenCalledTimes(input.expected === 0 ? 0 : 1);
    });

    it('sends the discounted order amount to Alipay rather than the original annual price', async () => {
      const { order } = await prepare(cases[0]);
      const alipay = { pagePayment: jest.fn().mockResolvedValue('mock-payment-form') };
      const payment = new PaymentService(prisma, { get: () => 'https://sep.example' } as never,
        service, alipay as never, {} as never, {} as never, {} as never);
      jest.spyOn(payment, 'initializeAlipay').mockResolvedValue(undefined);
      await payment.createAlipayPayment(order.id);
      expect(alipay.pagePayment).toHaveBeenCalledWith(expect.objectContaining({ totalAmount: '800' }));
      expect(prisma.subscription.create).not.toHaveBeenCalled();
    });
  });

  describe('createBundle', () => {
    const bundle = {
      id: 'bundle-1',
      name: 'Operations bundle',
      priceCNY: new Decimal(300),
      periodMonths: 12,
      items: [
        {
          id: 'bundle-item-1', employeeId: 'emp-1', periodMonths: 12, includedComputeCNY: null,
          employee: { id: 'emp-1', name: 'Sales', version: '1.0.0', annualPriceCNY: new Decimal(100), includedComputeCNY: null },
        },
        {
          id: 'bundle-item-2', employeeId: 'emp-2', periodMonths: 12, includedComputeCNY: new Decimal(0),
          employee: { id: 'emp-2', name: 'Support', version: '2.1.0', annualPriceCNY: new Decimal(300), includedComputeCNY: null },
        },
      ],
    };

    it('creates a pending bundle order with server-calculated employee price and compute snapshots', async () => {
      bundleService.getForPurchase.mockResolvedValue(bundle);
      prisma.order.create.mockResolvedValue({ id: 'order-bundle-1', totalAmount: new Decimal(300) });

      await service.createBundle('ent-1', 'user-1', 'bundle-1');

      const create = prisma.order.create.mock.calls[0][0];
      expect(create.data).toMatchObject({
        enterpriseId: 'ent-1',
        createdBy: 'user-1',
        orderType: 'BUNDLE',
        bundleId: 'bundle-1',
        bundleName: 'Operations bundle',
        totalAmount: new Decimal(300),
        status: 'PENDING',
      });
      expect(create.data.items.create.map((item: any) => ({
        employeeId: item.employeeId,
        employeeVersion: item.employeeVersion,
        purchaseAmountCNY: item.purchaseAmountCNY.toString(),
        includedComputeCNY: item.includedComputeCNY.toString(),
      }))).toEqual([
        { employeeId: 'emp-1', employeeVersion: '1.0.0', purchaseAmountCNY: '75', includedComputeCNY: '20' },
        { employeeId: 'emp-2', employeeVersion: '2.1.0', purchaseAmountCNY: '225', includedComputeCNY: '0' },
      ]);
    });

    it('allows purchasing the bundle if the enterprise already subscribes to an included employee', async () => {
      bundleService.getForPurchase.mockResolvedValue(bundle);
      prisma.order.create.mockResolvedValue({ id: 'order-bundle-1' });

      await service.createBundle('ent-1', 'user-1', 'bundle-1');

      expect(prisma.subscription.findMany).not.toHaveBeenCalled();
      expect(prisma.order.create).toHaveBeenCalledWith(expect.objectContaining({
        data: expect.objectContaining({ orderType: 'BUNDLE', bundleId: 'bundle-1' }),
      }));
    });

    it('keeps rounded employee allocations non-negative and within a low bundle price', async () => {
      const tinyBundle = {
        ...bundle,
        priceCNY: new Decimal('0.02'),
        items: Array.from({ length: 4 }, (_, index) => ({
          id: `item-${index}`,
          employeeId: `emp-${index}`,
          periodMonths: 12,
          includedComputeCNY: null,
          employee: {
            id: `emp-${index}`,
            name: `Employee ${index}`,
            version: '1.0.0',
            annualPriceCNY: new Decimal(1),
            includedComputeCNY: null,
          },
        })),
      };
      bundleService.getForPurchase.mockResolvedValue(tinyBundle);
      prisma.order.create.mockResolvedValue({ id: 'tiny-order' });

      await service.createBundle('ent-1', 'user-1', 'bundle-tiny');

      const amounts = prisma.order.create.mock.calls[0][0].data.items.create
        .map((item: any) => item.purchaseAmountCNY);
      expect(amounts.every((amount: Decimal) => amount.greaterThanOrEqualTo(0))).toBe(true);
      expect(amounts.reduce((sum: Decimal, amount: Decimal) => sum.add(amount), new Decimal(0)).toString()).toBe('0.02');
    });
  });

  describe("fulfill", () => {
    it("关闭企业的待付款订单拒绝履约，保留人工对账状态", async () => {
      prisma.order.findUnique.mockResolvedValue({ id: 'order-1', status: 'PENDING', enterpriseId: 'ent-1', createdBy: 'user-1', items: [] });
      prisma.$queryRaw.mockResolvedValueOnce([{ status: 'ACTIVE' }]).mockResolvedValueOnce([{ status: 'CLOSED' }]);
      await expect(service.fulfill('order-1', 'trade-1')).rejects.toThrow(ConflictException);
      expect(prisma.order.update).not.toHaveBeenCalled();
      expect(prisma.subscription.create).not.toHaveBeenCalled();
    });

    it("订单不存在应返回 404", async () => {
      prisma.order.findUnique.mockResolvedValue(null);

      await expect(service.fulfill("order-999", "alipay-123")).rejects.toThrow(
        NotFoundException,
      );
    });

    it("已支付订单应跳过重复处理", async () => {
      prisma.order.findUnique.mockResolvedValue({
        id: "order-1",
        status: "PAID",
      });

      const result = await service.fulfill("order-1", "alipay-123");

      expect(result.status).toBe("PAID");
      expect(prisma.$transaction).not.toHaveBeenCalled();
    });

    it("非 PENDING 订单应拒绝履约", async () => {
      prisma.order.findUnique.mockResolvedValue({
        id: "order-1",
        status: "CLOSED",
      });

      await expect(service.fulfill("order-1", "alipay-123")).rejects.toThrow(
        BadRequestException,
      );
    });

    it("应成功履约并完成所有操作", async () => {
      const mockOrder = {
        id: "order-1",
        orderNo: "20260811120000123456",
        enterpriseId: "ent-1",
        status: "PENDING",
        items: [
          {
            id: "item-1",
            employeeId: "emp-1",
            employeeName: "销售助手",
            periodMonths: 12,
            includedComputeCNY: new Decimal(2000),
            employee: {},
          },
        ],
      };

      prisma.order.findUnique.mockResolvedValue(mockOrder);
      prisma.order.update.mockResolvedValue({ ...mockOrder, status: "PAID" });
      prisma.subscription.findUnique.mockResolvedValue(null);
      prisma.digitalEmployee.findUnique.mockResolvedValue({ version: "2.1.0" });
      prisma.cartItem.deleteMany.mockResolvedValue({ count: 1 });

      await service.fulfill("order-1", "alipay-123");

      expect(prisma.order.update).toHaveBeenCalledWith({
        where: { id: "order-1" },
        data: expect.objectContaining({
          status: "PAID",
          payTradeNo: "alipay-123",
          paidAt: expect.any(Date),
        }),
      });

      expect(prisma.subscription.create).toHaveBeenCalled();
      expect(prisma.subscription.create.mock.calls[0][0].data.name).toBeNull();
      // expiresAt 取履约算出的订阅到期日（下单周期推出），不再依赖建订阅的返回值
      expect(prisma.employeeGrant.create).toHaveBeenCalledWith({
        data: {
          subscriptionId: "sub-1",
          memberId: "mem-admin",
          expiresAt: expect.any(Date),
        },
      });
      // 赠送额度按下单时的快照发放为人民币余额，不再往旧算力账户充值
      expect(creditService.grantSubscriptionCredit).toHaveBeenCalledWith(
        prisma,
        expect.objectContaining({
          subscriptionId: "sub-1",
          enterpriseId: "ent-1",
          employeeId: "emp-1",
          grantedCNY: 2000,
          sourceType: "order",
          sourceId: "order-1",
        }),
      );
      expect(prisma.cartItem.deleteMany).toHaveBeenCalledWith({
        where: {
          enterpriseId: "ent-1",
          employeeId: { in: ["emp-1"] },
        },
      });
    });

    it("❗履约只建雇佣关系，不再按数量创建实例", async () => {
      const mockOrder = {
        id: "order-1",
        orderNo: "20260811120000123456",
        enterpriseId: "ent-1",
        status: "PENDING",
        items: [
          {
            id: "item-1",
            employeeId: "emp-1",
            employeeName: "销售助手",
            periodMonths: 12,
            includedComputeCNY: new Decimal(0),
            employee: {},
          },
        ],
      };

      prisma.order.findUnique.mockResolvedValue(mockOrder);
      prisma.order.update.mockResolvedValue({ ...mockOrder, status: "PAID" });
      prisma.subscription.findUnique.mockResolvedValue(null);
      prisma.digitalEmployee.findUnique.mockResolvedValue({ version: "2.1.0" });
      prisma.cartItem.deleteMany.mockResolvedValue({ count: 1 });

      await service.fulfill("order-1", "alipay-123");

      // 一个订单项 → 恰好一次 upsert，不循环建实例
      expect(prisma.subscription.create).toHaveBeenCalledTimes(1);
      expect(prisma.employeeInstance).toBeUndefined();
    });

    it("支付履约后自动授权给下单的企业管理员", async () => {
      const mockOrder = {
        id: "order-1",
        orderNo: "20260811120000123456",
        enterpriseId: "ent-1",
        createdBy: "admin-user",
        status: "PENDING",
        items: [
          {
            id: "item-1",
            employeeId: "emp-1",
            employeeName: "销售助手",
            periodMonths: 12,
            includedComputeCNY: new Decimal(0),
            employee: {},
          },
        ],
      };

      prisma.order.findUnique.mockResolvedValue(mockOrder);
      prisma.order.update.mockResolvedValue({ ...mockOrder, status: "PAID" });
      prisma.subscription.findUnique.mockResolvedValue(null);
      prisma.subscription.create.mockResolvedValue({
        id: "sub-1",
        endDate: new Date("2027-08-28"),
      });
      prisma.digitalEmployee.findUnique.mockResolvedValue({ version: "2.1.0" });
      prisma.cartItem.deleteMany.mockResolvedValue({ count: 1 });

      await service.fulfill("order-1", "alipay-123");

      expect(prisma.enterpriseMember.findUnique).toHaveBeenCalledWith({
        where: {
          userId_enterpriseId: {
            userId: "admin-user",
            enterpriseId: "ent-1",
          },
        },
        select: { id: true, role: true },
      });
      expect(prisma.employeeGrant.create).toHaveBeenCalledWith({
        data: {
          subscriptionId: "sub-1",
          memberId: "mem-admin",
          expiresAt: expect.any(Date),
        },
      });
    });

    it("已有管理员授权时更新到新的订阅到期日，不重复创建", async () => {
      const mockOrder = {
        id: "order-1",
        orderNo: "20260811120000123456",
        enterpriseId: "ent-1",
        createdBy: "admin-user",
        status: "PENDING",
        items: [
          {
            id: "item-1",
            employeeId: "emp-1",
            employeeName: "销售助手",
            periodMonths: 12,
            includedComputeCNY: new Decimal(0),
            employee: {},
          },
        ],
      };

      prisma.order.findUnique.mockResolvedValue(mockOrder);
      prisma.order.update.mockResolvedValue({ ...mockOrder, status: "PAID" });
      prisma.subscription.findUnique.mockResolvedValue(null);
      prisma.subscription.create.mockResolvedValue({
        id: "sub-1",
        endDate: new Date("2027-08-28"),
      });
      prisma.digitalEmployee.findUnique.mockResolvedValue({ version: "2.1.0" });
      prisma.employeeGrant.findFirst.mockResolvedValue({ id: "grant-1" });
      prisma.cartItem.deleteMany.mockResolvedValue({ count: 1 });

      await service.fulfill("order-1", "alipay-123");

      expect(prisma.employeeGrant.update).toHaveBeenCalledWith({
        where: { id: "grant-1" },
        data: { expiresAt: expect.any(Date) },
      });
      expect(prisma.employeeGrant.create).not.toHaveBeenCalled();
    });

    it("非企业管理员创建的订单不能履约", async () => {
      prisma.enterpriseMember.findUnique.mockResolvedValue({
        id: "mem-member",
        role: "MEMBER",
      });
      prisma.order.findUnique.mockResolvedValue({
        id: "order-1",
        enterpriseId: "ent-1",
        createdBy: "member-user",
        status: "PENDING",
        items: [],
      });

      await expect(service.fulfill("order-1", "alipay-123")).rejects.toThrow(
        BadRequestException,
      );
      expect(prisma.order.update).not.toHaveBeenCalled();
    });

    it("雇佣关系锁定履约时刻的模板版本，而非写死版本号", async () => {
      const mockOrder = {
        id: "order-1",
        orderNo: "20260811120000123456",
        enterpriseId: "ent-1",
        status: "PENDING",
        items: [
          {
            id: "item-1",
            employeeId: "emp-1",
            employeeName: "销售助手",
            periodMonths: 12,
            includedComputeCNY: new Decimal(0),
            employee: {},
          },
        ],
      };

      prisma.order.findUnique.mockResolvedValue(mockOrder);
      prisma.order.update.mockResolvedValue({ ...mockOrder, status: "PAID" });
      prisma.subscription.findUnique.mockResolvedValue(null);
      prisma.digitalEmployee.findUnique.mockResolvedValue({ version: "2.1.0" });
      prisma.cartItem.deleteMany.mockResolvedValue({ count: 1 });

      await service.fulfill("order-1", "alipay-123");

      const createArg = prisma.subscription.create.mock.calls[0][0];
      expect(createArg.data).toMatchObject({
        enterpriseId: "ent-1",
        employeeId: "emp-1",
        status: "ACTIVE",
        templateVersion: "2.1.0",
        name: null,
      });
    });

    it("订单项对应的员工已被删除时报 404，不落半份雇佣关系", async () => {
      const mockOrder = {
        id: "order-1",
        orderNo: "20260811120000123456",
        enterpriseId: "ent-1",
        status: "PENDING",
        items: [
          {
            id: "item-1",
            employeeId: "emp-gone",
            employeeName: "销售助手",
            periodMonths: 12,
            includedComputeCNY: new Decimal(0),
            employee: {},
          },
        ],
      };

      prisma.order.findUnique.mockResolvedValue(mockOrder);
      prisma.order.update.mockResolvedValue({ ...mockOrder, status: "PAID" });
      prisma.digitalEmployee.findUnique.mockResolvedValue(null);

      await expect(service.fulfill("order-1", "alipay-123")).rejects.toThrow(
        NotFoundException,
      );

      expect(prisma.subscription.create).not.toHaveBeenCalled();
    });
  });
});
