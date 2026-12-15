import React, { useState } from 'react';
import {
  Alert,
  Badge,
  Button,
  Card,
  Checkbox,
  Group,
  Modal,
  MultiSelect,
  PasswordInput,
  Select,
  SimpleGrid,
  Stack,
  Table,
  Text,
  TextInput,
  Textarea,
  Title,
} from '@mantine/core';
import { notifications } from '@mantine/notifications';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useSearchParams } from 'react-router-dom';
import type { SessionUser } from '@chatbox/shared';
import { apiFetch } from '../api';

function fmtINR(n: number | string | null | undefined): string {
  const num = Number(n ?? 0);
  return '₹' + num.toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}

interface PageProps {
  user: SessionUser;
  activeCentre: string;
  asOfDate: string;
  onSelectRecord: (id: string | null) => void;
  selectedRecordId: string | null;
}

export function DashboardPage({ activeCentre }: PageProps) {
  const { data, error, isLoading } = useQuery({
    queryKey: ['dashboard', activeCentre],
    queryFn: () => apiFetch<any>(`/api/portal/dashboard?centre=${encodeURIComponent(activeCentre)}`),
  });

  if (isLoading) return <Text size="sm">Loading dashboard...</Text>;
  if (error) return <Alert color="red">{(error as Error).message}</Alert>;

  return (
    <Stack gap="md">
      <Group justify="space-between">
        <Title order={3}>Operations Overview ({data.scopeLabel})</Title>
        <Badge color="gray" variant="light">
          Business Date: {data.asOfDate}
        </Badge>
      </Group>

      <SimpleGrid cols={{ base: 1, sm: 3 }}>
        <Card withBorder radius="md" p="md">
          <Text size="xs" c="dimmed" tt="uppercase" fw={700}>
            Today Net Revenue
          </Text>
          <Text fw={800} size="xl" mt={4}>
            {data.todayRevenue ? fmtINR(data.todayRevenue.netRevenue) : 'Restricted for Role'}
          </Text>
          {data.todayRevenue && (
            <Text size="xs" c="dimmed" mt={4}>
              {data.todayRevenue.completedOrders} completed orders • {data.todayRevenue.voidOrders} voids
            </Text>
          )}
        </Card>

        <Card withBorder radius="md" p="md">
          <Text size="xs" c="dimmed" tt="uppercase" fw={700}>
            Today Party & Group Events
          </Text>
          <Text fw={800} size="xl" mt={4}>
            {data.todayPartiesCount}
          </Text>
          <Text size="xs" c="dimmed" mt={4}>
            Scheduled birthday & group Hall slots
          </Text>
        </Card>

        <Card withBorder radius="md" p="md">
          <Text size="xs" c="dimmed" tt="uppercase" fw={700}>
            Low-Stock Inventory Lines
          </Text>
          <Text fw={800} size="xl" mt={4} c={data.lowStockCount > 0 ? 'orange.7' : undefined}>
            {data.lowStockCount}
          </Text>
          <Text size="xs" c="dimmed" mt={4}>
            Items at or below reorder threshold
          </Text>
        </Card>
      </SimpleGrid>
    </Stack>
  );
}

export function PartiesPage({ activeCentre, asOfDate, onSelectRecord, selectedRecordId }: PageProps) {
  const [searchParams, setSearchParams] = useSearchParams();
  const dateFilter = searchParams.get('date') || asOfDate;
  const centreFilter = searchParams.get('centre') || activeCentre;

  const { data, error, isLoading } = useQuery({
    queryKey: ['parties', centreFilter, dateFilter],
    queryFn: () =>
      apiFetch<any>(
        `/api/portal/parties?centre=${encodeURIComponent(centreFilter)}&date=${encodeURIComponent(dateFilter)}`
      ),
  });

  return (
    <Stack gap="md">
      <Group justify="space-between">
        <Title order={3}>Party & Event Bookings</Title>
        <Group gap="xs">
          <TextInput
            size="xs"
            type="date"
            label="Event Date Filter"
            value={dateFilter}
            onChange={(e) => {
              const next = new URLSearchParams(searchParams);
              next.set('date', e.currentTarget.value);
              setSearchParams(next);
            }}
          />
        </Group>
      </Group>

      {error && <Alert color="red">{(error as Error).message}</Alert>}
      {isLoading && <Text size="sm">Loading party schedule...</Text>}
      {data && (
        <Card withBorder p="sm">
          <Text size="xs" c="dimmed" mb="xs">
            Showing {data.rows.length} Party/Event bookings for <b>{data.date}</b> ({data.scope}). Click a row to pass
            its ID as selected-record context to the chat assistant.
          </Text>
          <Table striped highlightOnHover withTableBorder fz="xs">
            <Table.Thead>
              <Table.Tr>
                <Table.Th>Booking ID</Table.Th>
                <Table.Th>Centre</Table.Th>
                <Table.Th>Date</Table.Th>
                <Table.Th>Slot</Table.Th>
                <Table.Th>Hall</Table.Th>
                <Table.Th>Package</Table.Th>
                <Table.Th>Guests</Table.Th>
                <Table.Th>Status</Table.Th>
                <Table.Th>Deposit Paid</Table.Th>
              </Table.Tr>
            </Table.Thead>
            <Table.Tbody>
              {data.rows.map((r: any) => (
                <Table.Tr
                  key={r.bookingCode}
                  bg={selectedRecordId === r.bookingCode ? 'indigo.0' : undefined}
                  style={{ cursor: 'pointer' }}
                  onClick={() => onSelectRecord(r.bookingCode)}
                >
                  <Table.Td fw={600}>{r.bookingCode}</Table.Td>
                  <Table.Td>{r.centreCode}</Table.Td>
                  <Table.Td>{r.eventDate}</Table.Td>
                  <Table.Td>{r.slotStart}</Table.Td>
                  <Table.Td>{r.hallName || '-'}</Table.Td>
                  <Table.Td>{r.packageName}</Table.Td>
                  <Table.Td>{r.guestCount}</Table.Td>
                  <Table.Td>
                    <Badge size="xs" color={r.status === 'CANCELLED' ? 'red' : 'green'}>
                      {r.status}
                    </Badge>
                  </Table.Td>
                  <Table.Td>{fmtINR(r.depositPaid)}</Table.Td>
                </Table.Tr>
              ))}
            </Table.Tbody>
          </Table>
        </Card>
      )}
    </Stack>
  );
}

export function BookingsPage({ activeCentre, asOfDate, onSelectRecord, selectedRecordId }: PageProps) {
  const [searchParams, setSearchParams] = useSearchParams();
  const dateFilter = searchParams.get('date') || asOfDate;
  const centreFilter = searchParams.get('centre') || activeCentre;

  const { data, error } = useQuery({
    queryKey: ['bookings', centreFilter, dateFilter],
    queryFn: () =>
      apiFetch<any>(
        `/api/portal/bookings?centre=${encodeURIComponent(centreFilter)}&date=${encodeURIComponent(dateFilter)}`
      ),
  });

  return (
    <Stack gap="md">
      <Group justify="space-between">
        <Title order={3}>All Slot & Party Bookings</Title>
        <TextInput
          size="xs"
          type="date"
          label="Date Filter"
          value={dateFilter}
          onChange={(e) => {
            const next = new URLSearchParams(searchParams);
            next.set('date', e.currentTarget.value);
            setSearchParams(next);
          }}
        />
      </Group>
      {error && <Alert color="red">{(error as Error).message}</Alert>}
      {data && (
        <Card withBorder p="sm">
          <Table striped highlightOnHover withTableBorder fz="xs">
            <Table.Thead>
              <Table.Tr>
                <Table.Th>Booking ID</Table.Th>
                <Table.Th>Centre</Table.Th>
                <Table.Th>Type</Table.Th>
                <Table.Th>Date</Table.Th>
                <Table.Th>Slot</Table.Th>
                <Table.Th>Package / Item</Table.Th>
                <Table.Th>Guests</Table.Th>
                <Table.Th>Status</Table.Th>
                <Table.Th>Total</Table.Th>
              </Table.Tr>
            </Table.Thead>
            <Table.Tbody>
              {data.rows.map((r: any) => (
                <Table.Tr
                  key={r.booking_code}
                  bg={selectedRecordId === r.booking_code ? 'indigo.0' : undefined}
                  style={{ cursor: 'pointer' }}
                  onClick={() => onSelectRecord(r.booking_code)}
                >
                  <Table.Td fw={600}>{r.booking_code}</Table.Td>
                  <Table.Td>{r.centre_code}</Table.Td>
                  <Table.Td>{r.booking_type}</Table.Td>
                  <Table.Td>{r.event_date}</Table.Td>
                  <Table.Td>{r.slot_start}</Table.Td>
                  <Table.Td>{r.package_name}</Table.Td>
                  <Table.Td>{r.guest_count}</Table.Td>
                  <Table.Td>{r.status}</Table.Td>
                  <Table.Td>{fmtINR(r.total_amount)}</Table.Td>
                </Table.Tr>
              ))}
            </Table.Tbody>
          </Table>
        </Card>
      )}
    </Stack>
  );
}

export function InventoryPage({ activeCentre }: PageProps) {
  const [searchParams, setSearchParams] = useSearchParams();
  const centreFilter = searchParams.get('centre') || activeCentre;
  const lowOnly = searchParams.get('lowOnly') === 'true';

  const { data, error } = useQuery({
    queryKey: ['inventory', centreFilter, lowOnly],
    queryFn: () =>
      apiFetch<any>(`/api/portal/inventory?centre=${encodeURIComponent(centreFilter)}&lowOnly=${lowOnly}`),
  });

  return (
    <Stack gap="md">
      <Group justify="space-between">
        <Title order={3}>Centre Inventory & Reorder Levels</Title>
        <Checkbox
          label="Show low-stock items only"
          checked={lowOnly}
          onChange={(e) => {
            const next = new URLSearchParams(searchParams);
            next.set('lowOnly', String(e.currentTarget.checked));
            setSearchParams(next);
          }}
        />
      </Group>
      {error && <Alert color="red">{(error as Error).message}</Alert>}
      {data && (
        <Card withBorder p="sm">
          <Table striped withTableBorder fz="xs">
            <Table.Thead>
              <Table.Tr>
                <Table.Th>Centre</Table.Th>
                <Table.Th>SKU</Table.Th>
                <Table.Th>Product</Table.Th>
                <Table.Th>Category</Table.Th>
                <Table.Th>Qty On Hand</Table.Th>
                <Table.Th>Reorder Level</Table.Th>
                <Table.Th>Status</Table.Th>
              </Table.Tr>
            </Table.Thead>
            <Table.Tbody>
              {data.rows.map((r: any) => (
                <Table.Tr key={`${r.centreCode}-${r.sku}`}>
                  <Table.Td>{r.centreCode}</Table.Td>
                  <Table.Td fw={600}>{r.sku}</Table.Td>
                  <Table.Td>{r.productName}</Table.Td>
                  <Table.Td>{r.category}</Table.Td>
                  <Table.Td>{r.qtyOnHand}</Table.Td>
                  <Table.Td>{r.reorderLevel}</Table.Td>
                  <Table.Td>
                    <Badge size="xs" color={r.isLowStock ? 'red' : 'teal'}>
                      {r.isLowStock ? 'LOW STOCK' : 'OK'}
                    </Badge>
                  </Table.Td>
                </Table.Tr>
              ))}
            </Table.Tbody>
          </Table>
        </Card>
      )}
    </Stack>
  );
}

export function MembershipsPage({ activeCentre }: PageProps) {
  const { data, error } = useQuery({
    queryKey: ['memberships', activeCentre],
    queryFn: () => apiFetch<any>(`/api/portal/memberships?centre=${encodeURIComponent(activeCentre)}`),
  });

  return (
    <Stack gap="md">
      <Title order={3}>Memberships (Masked Customer PII)</Title>
      {error && <Alert color="red">{(error as Error).message}</Alert>}
      {data && (
        <Card withBorder p="sm">
          <Table striped withTableBorder fz="xs">
            <Table.Thead>
              <Table.Tr>
                <Table.Th>Membership ID</Table.Th>
                <Table.Th>Customer</Table.Th>
                <Table.Th>Masked Phone</Table.Th>
                <Table.Th>Centre</Table.Th>
                <Table.Th>Plan</Table.Th>
                <Table.Th>Tier</Table.Th>
                <Table.Th>Status</Table.Th>
                <Table.Th>End Date</Table.Th>
                <Table.Th>Visits Left</Table.Th>
              </Table.Tr>
            </Table.Thead>
            <Table.Tbody>
              {data.rows.map((r: any) => (
                <Table.Tr key={r.membership_code}>
                  <Table.Td fw={600}>{r.membership_code}</Table.Td>
                  <Table.Td>{r.customer_name}</Table.Td>
                  <Table.Td>{r.phone_masked}</Table.Td>
                  <Table.Td>{r.centre_code}</Table.Td>
                  <Table.Td>{r.plan_name}</Table.Td>
                  <Table.Td>{r.tier_name}</Table.Td>
                  <Table.Td>
                    <Badge size="xs" color={r.status === 'ACTIVE' ? 'green' : 'gray'}>
                      {r.status}
                    </Badge>
                  </Table.Td>
                  <Table.Td>{r.end_date}</Table.Td>
                  <Table.Td>{r.balance_visits}</Table.Td>
                </Table.Tr>
              ))}
            </Table.Tbody>
          </Table>
        </Card>
      )}
    </Stack>
  );
}

export function CustomersPage({ activeCentre }: PageProps) {
  const [search, setSearch] = useState('');
  const { data, error } = useQuery({
    queryKey: ['customers', activeCentre, search],
    queryFn: () =>
      apiFetch<any>(
        `/api/portal/customers?centre=${encodeURIComponent(activeCentre)}&search=${encodeURIComponent(search)}`
      ),
  });

  return (
    <Stack gap="md">
      <Group justify="space-between">
        <Title order={3}>Customers Directory (AES-256-GCM Encrypted Phone/Email)</Title>
        <TextInput
          size="xs"
          placeholder="Search customer name..."
          value={search}
          onChange={(e) => setSearch(e.currentTarget.value)}
        />
      </Group>
      {error && <Alert color="red">{(error as Error).message}</Alert>}
      {data && (
        <Card withBorder p="sm">
          <Table striped withTableBorder fz="xs">
            <Table.Thead>
              <Table.Tr>
                <Table.Th>Customer ID</Table.Th>
                <Table.Th>Full Name</Table.Th>
                <Table.Th>Masked Phone</Table.Th>
                <Table.Th>Home Centre</Table.Th>
                <Table.Th>Registered</Table.Th>
              </Table.Tr>
            </Table.Thead>
            <Table.Tbody>
              {data.rows.map((r: any) => (
                <Table.Tr key={r.customer_code}>
                  <Table.Td fw={600}>{r.customer_code}</Table.Td>
                  <Table.Td>{r.full_name}</Table.Td>
                  <Table.Td>{r.phone_masked}</Table.Td>
                  <Table.Td>{r.home_centre_code}</Table.Td>
                  <Table.Td>{r.created_date}</Table.Td>
                </Table.Tr>
              ))}
            </Table.Tbody>
          </Table>
        </Card>
      )}
    </Stack>
  );
}

export function ProductsPage() {
  const { data, error } = useQuery({
    queryKey: ['products'],
    queryFn: () => apiFetch<any>('/api/portal/products'),
  });

  return (
    <Stack gap="md">
      <Title order={3}>Master Products & Packages Catalogue (ADM05 / ADM06 — Read Only)</Title>
      {error && <Alert color="red">{(error as Error).message}</Alert>}
      {data && (
        <Card withBorder p="sm">
          <Table striped withTableBorder fz="xs">
            <Table.Thead>
              <Table.Tr>
                <Table.Th>SKU</Table.Th>
                <Table.Th>Name</Table.Th>
                <Table.Th>Category</Table.Th>
                <Table.Th>Type</Table.Th>
                <Table.Th>Outlet</Table.Th>
                <Table.Th>Price</Table.Th>
              </Table.Tr>
            </Table.Thead>
            <Table.Tbody>
              {data.rows.map((r: any) => (
                <Table.Tr key={r.sku}>
                  <Table.Td fw={600}>{r.sku}</Table.Td>
                  <Table.Td>{r.name}</Table.Td>
                  <Table.Td>{r.category}</Table.Td>
                  <Table.Td>{r.product_type}</Table.Td>
                  <Table.Td>{r.outlet_code || '-'}</Table.Td>
                  <Table.Td>{fmtINR(r.unit_price)}</Table.Td>
                </Table.Tr>
              ))}
            </Table.Tbody>
          </Table>
        </Card>
      )}
    </Stack>
  );
}

export function ReportsPage({ activeCentre, asOfDate }: PageProps) {
  const [searchParams, setSearchParams] = useSearchParams();
  const startDate = searchParams.get('startDate') || `${asOfDate.slice(0, 7)}-01`;
  const endDate = searchParams.get('endDate') || asOfDate;
  const centreFilter = searchParams.get('centre') || activeCentre;

  const { data, error } = useQuery({
    queryKey: ['reports', centreFilter, startDate, endDate],
    queryFn: () =>
      apiFetch<any>(
        `/api/portal/reports?centre=${encodeURIComponent(centreFilter)}&startDate=${startDate}&endDate=${endDate}`
      ),
  });

  return (
    <Stack gap="md">
      <Group justify="space-between">
        <Title order={3}>Financial & Operational Revenue Reports</Title>
        <Group gap="xs">
          <TextInput
            size="xs"
            type="date"
            label="From"
            value={startDate}
            onChange={(e) => {
              const next = new URLSearchParams(searchParams);
              next.set('startDate', e.currentTarget.value);
              setSearchParams(next);
            }}
          />
          <TextInput
            size="xs"
            type="date"
            label="To"
            value={endDate}
            onChange={(e) => {
              const next = new URLSearchParams(searchParams);
              next.set('endDate', e.currentTarget.value);
              setSearchParams(next);
            }}
          />
        </Group>
      </Group>
      {error && <Alert color="red">{(error as Error).message}</Alert>}
      {data && (
        <>
          <SimpleGrid cols={{ base: 1, sm: 3 }}>
            <Card withBorder>
              <Text size="xs" c="dimmed">
                Net Revenue ({data.scope})
              </Text>
              <Text fw={800} size="lg">
                {fmtINR(data.summary.netRevenue)}
              </Text>
            </Card>
            <Card withBorder>
              <Text size="xs" c="dimmed">
                Gross Sales / Discounts
              </Text>
              <Text fw={700} size="md">
                {fmtINR(data.summary.grossRevenue)} / -{fmtINR(data.summary.discountTotal)}
              </Text>
            </Card>
            <Card withBorder>
              <Text size="xs" c="dimmed">
                Completed / Void / Refunded Orders
              </Text>
              <Text fw={700} size="md">
                {data.summary.completedOrders} / {data.summary.voidOrders} / {data.summary.refundedOrders}
              </Text>
            </Card>
          </SimpleGrid>

          <SimpleGrid cols={{ base: 1, md: 2 }}>
            <Card withBorder p="sm">
              <Text fw={700} size="sm" mb="xs">
                By Centre
              </Text>
              <Table striped withTableBorder fz="xs">
                <Table.Thead>
                  <Table.Tr>
                    <Table.Th>Centre</Table.Th>
                    <Table.Th>Orders</Table.Th>
                    <Table.Th>Net Revenue</Table.Th>
                  </Table.Tr>
                </Table.Thead>
                <Table.Tbody>
                  {data.byCentre.map((r: any) => (
                    <Table.Tr key={r.dimensionKey}>
                      <Table.Td fw={600}>{r.dimensionKey}</Table.Td>
                      <Table.Td>{r.completedOrders}</Table.Td>
                      <Table.Td>{fmtINR(r.netRevenue)}</Table.Td>
                    </Table.Tr>
                  ))}
                </Table.Tbody>
              </Table>
            </Card>

            <Card withBorder p="sm">
              <Text fw={700} size="sm" mb="xs">
                By Payment Mode
              </Text>
              <Table striped withTableBorder fz="xs">
                <Table.Thead>
                  <Table.Tr>
                    <Table.Th>Tender Mode</Table.Th>
                    <Table.Th>Orders</Table.Th>
                    <Table.Th>Net Revenue</Table.Th>
                  </Table.Tr>
                </Table.Thead>
                <Table.Tbody>
                  {data.byMode.map((r: any) => (
                    <Table.Tr key={r.dimensionKey}>
                      <Table.Td fw={600}>{r.dimensionKey}</Table.Td>
                      <Table.Td>{r.completedOrders}</Table.Td>
                      <Table.Td>{fmtINR(r.netRevenue)}</Table.Td>
                    </Table.Tr>
                  ))}
                </Table.Tbody>
              </Table>
            </Card>
          </SimpleGrid>
        </>
      )}
    </Stack>
  );
}

/**
 * ADM19 In-App User & Role Administration with Maker-Checker (Approved Decision G2-10, D05, IR-09).
 */
export function UserAdminPage({ user }: PageProps) {
  const qc = useQueryClient();
  const [modalOpen, setModalOpen] = useState(false);
  const [username, setUsername] = useState('');
  const [displayName, setDisplayName] = useState('');
  const [password, setPassword] = useState('');
  const [roleCode, setRoleCode] = useState('FRONT_OFFICE_CASHIER');
  const [nationalScope, setNationalScope] = useState(false);
  const [centres, setCentres] = useState<string[]>(['NOIDA']);
  const [staffCode, setStaffCode] = useState('');
  const [reason, setReason] = useState('');

  const { data, error } = useQuery({
    queryKey: ['admin-users'],
    queryFn: () => apiFetch<any>('/api/admin/users'),
  });

  const submitCreateUser = async () => {
    try {
      await apiFetch('/api/admin/requests/create-user', {
        method: 'POST',
        body: JSON.stringify({
          username,
          displayName,
          initialPasswordPlain: password,
          roleCode,
          nationalScope,
          centreCodes: centres,
          staffCode: staffCode || null,
          reason,
        }),
      });
      notifications.show({
        color: 'green',
        title: 'Maker Request Submitted',
        message: 'Pending approval by a different National / System Admin (D05 Maker-Checker).',
      });
      setModalOpen(false);
      setUsername('');
      setDisplayName('');
      setPassword('');
      setReason('');
      qc.invalidateQueries({ queryKey: ['admin-users'] });
    } catch (err: any) {
      notifications.show({ color: 'red', title: 'Request Blocked', message: err.message });
    }
  };

  const handleDecision = async (reqId: string, decision: 'APPROVE' | 'REJECT') => {
    try {
      await apiFetch(`/api/admin/requests/${reqId}/decide`, {
        method: 'POST',
        body: JSON.stringify({
          decision,
          checkerNote: `${decision}D via ADM19 screen by ${user.username}`,
        }),
      });
      notifications.show({ color: 'teal', title: `Request ${decision}D`, message: 'Audit log appended.' });
      qc.invalidateQueries({ queryKey: ['admin-users'] });
    } catch (err: any) {
      notifications.show({ color: 'red', title: 'Maker-Checker Violation Blocked', message: err.message });
    }
  };

  const handleToggleUser = async (targetId: string, isActive: boolean) => {
    try {
      await apiFetch(`/api/admin/requests/toggle-user/${targetId}`, {
        method: 'POST',
        body: JSON.stringify({
          action: isActive ? 'REVOKE_USER' : 'ACTIVATE_USER',
          reason: `${isActive ? 'Revocation' : 'Reactivation'} initiated by ${user.username}`,
        }),
      });
      notifications.show({
        color: 'blue',
        title: 'Change Request Queued',
        message: 'A second National / System Admin must approve this change.',
      });
      qc.invalidateQueries({ queryKey: ['admin-users'] });
    } catch (err: any) {
      notifications.show({ color: 'red', title: 'Error', message: err.message });
    }
  };

  if (error) return <Alert color="red">{(error as Error).message}</Alert>;
  if (!data) return <Text size="sm">Loading ADM19 User & Role Administration...</Text>;

  return (
    <Stack gap="md">
      <Group justify="space-between">
        <div>
          <Title order={3}>ADM19 — User & Role Administration (Maker-Checker)</Title>
          <Text size="xs" c="dimmed">
            D05 & IR-09 Enforced: Maker cannot approve own request; Finance self-grant is blocked; append-only audit.
          </Text>
        </div>
        <Button size="xs" onClick={() => setModalOpen(true)}>
          + Initiate New Staff User (Maker)
        </Button>
      </Group>

      {/* Pending & Historical Maker-Checker Requests */}
      <Card withBorder p="sm">
        <Text fw={700} size="sm" mb="xs">
          Maker-Checker Approval Queue
        </Text>
        <Table striped withTableBorder fz="xs">
          <Table.Thead>
            <Table.Tr>
              <Table.Th>Type</Table.Th>
              <Table.Th>Maker</Table.Th>
              <Table.Th>Details</Table.Th>
              <Table.Th>Reason</Table.Th>
              <Table.Th>Status</Table.Th>
              <Table.Th>Checker Action</Table.Th>
            </Table.Tr>
          </Table.Thead>
          <Table.Tbody>
            {data.requests.map((r: any) => {
              const isOwnRequest = r.maker_user_id === user.id;
              return (
                <Table.Tr key={r.id}>
                  <Table.Td fw={600}>{r.request_type}</Table.Td>
                  <Table.Td>{r.maker_username}</Table.Td>
                  <Table.Td>{JSON.stringify(r.safe_payload)}</Table.Td>
                  <Table.Td>{r.reason}</Table.Td>
                  <Table.Td>
                    <Badge
                      size="xs"
                      color={r.status === 'APPROVED' ? 'green' : r.status === 'REJECTED' ? 'red' : 'yellow'}
                    >
                      {r.status}
                    </Badge>
                  </Table.Td>
                  <Table.Td>
                    {r.status === 'PENDING' ? (
                      <Group gap={4}>
                        <Button
                          size="compact-xs"
                          color="green"
                          disabled={isOwnRequest}
                          title={isOwnRequest ? 'D05: Maker cannot approve own request' : 'Approve request'}
                          onClick={() => handleDecision(r.id, 'APPROVE')}
                        >
                          {isOwnRequest ? 'Maker (Blocked)' : 'Approve'}
                        </Button>
                        <Button
                          size="compact-xs"
                          color="red"
                          variant="outline"
                          disabled={isOwnRequest}
                          onClick={() => handleDecision(r.id, 'REJECT')}
                        >
                          Reject
                        </Button>
                      </Group>
                    ) : (
                      <Text size="xs" c="dimmed">
                        by {r.checker_username || '-'}
                      </Text>
                    )}
                  </Table.Td>
                </Table.Tr>
              );
            })}
          </Table.Tbody>
        </Table>
      </Card>

      {/* Active & Revoked Staff Accounts */}
      <Card withBorder p="sm">
        <Text fw={700} size="sm" mb="xs">
          Provisioned Named Staff Accounts
        </Text>
        <Table striped withTableBorder fz="xs">
          <Table.Thead>
            <Table.Tr>
              <Table.Th>Username</Table.Th>
              <Table.Th>Display Name</Table.Th>
              <Table.Th>Role</Table.Th>
              <Table.Th>National</Table.Th>
              <Table.Th>Centres</Table.Th>
              <Table.Th>Staff Code</Table.Th>
              <Table.Th>Status</Table.Th>
              <Table.Th>Revoke / Activate</Table.Th>
            </Table.Tr>
          </Table.Thead>
          <Table.Tbody>
            {data.users.map((u: any) => (
              <Table.Tr key={u.id}>
                <Table.Td fw={600}>{u.username}</Table.Td>
                <Table.Td>{u.display_name}</Table.Td>
                <Table.Td>{u.role_label}</Table.Td>
                <Table.Td>{u.national_scope || u.role_code === 'HEAD_OFFICE' ? 'YES' : 'NO'}</Table.Td>
                <Table.Td>{(u.centres || []).join(', ') || '-'}</Table.Td>
                <Table.Td>{u.staff_code || '-'}</Table.Td>
                <Table.Td>
                  <Badge size="xs" color={u.is_active ? 'green' : 'red'}>
                    {u.is_active ? 'ACTIVE' : 'REVOKED'}
                  </Badge>
                </Table.Td>
                <Table.Td>
                  <Button
                    size="compact-xs"
                    variant="light"
                    color={u.is_active ? 'red' : 'teal'}
                    onClick={() => handleToggleUser(u.id, u.is_active)}
                  >
                    {u.is_active ? 'Request Revoke' : 'Request Activate'}
                  </Button>
                </Table.Td>
              </Table.Tr>
            ))}
          </Table.Tbody>
        </Table>
      </Card>

      <Modal opened={modalOpen} onClose={() => setModalOpen(false)} title="Initiate New Staff Login (ADM19 Maker)">
        <Stack gap="xs">
          <TextInput label="Username" required value={username} onChange={(e) => setUsername(e.currentTarget.value)} />
          <TextInput
            label="Full Name"
            required
            value={displayName}
            onChange={(e) => setDisplayName(e.currentTarget.value)}
          />
          <PasswordInput
            label="Initial Password (min 8 chars)"
            required
            value={password}
            onChange={(e) => setPassword(e.currentTarget.value)}
          />
          <Select
            label="Role (POS-BR-001 + Head Office)"
            data={data.availableRoles.map((r: any) => ({ value: r.code, label: r.label }))}
            value={roleCode}
            onChange={(v) => v && setRoleCode(v)}
          />
          <MultiSelect
            label="Assigned Centres"
            data={data.availableCentres.map((c: any) => ({ value: c.code, label: `${c.code} — ${c.name}` }))}
            value={centres}
            onChange={setCentres}
          />
          <Checkbox
            label="Grant separate National scope"
            checked={nationalScope}
            onChange={(e) => setNationalScope(e.currentTarget.checked)}
          />
          <TextInput
            label="Linked Staff Code (for Cashier / CRM / Activity / Café own-scope)"
            placeholder="e.g. STF-NOIDA-CASH2"
            value={staffCode}
            onChange={(e) => setStaffCode(e.currentTarget.value)}
          />
          <Textarea
            label="Business Reason (Mandatory)"
            required
            value={reason}
            onChange={(e) => setReason(e.currentTarget.value)}
          />
          <Button mt="xs" onClick={submitCreateUser}>
            Submit Maker Request
          </Button>
        </Stack>
      </Modal>
    </Stack>
  );
}
