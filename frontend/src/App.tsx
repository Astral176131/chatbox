import React, { useEffect, useState } from 'react';
import {
  Alert,
  AppShell,
  Badge,
  Box,
  Button,
  Card,
  Center,
  Container,
  Divider,
  Group,
  Loader,
  NavLink,
  PasswordInput,
  Select,
  Stack,
  Text,
  TextInput,
  Title,
} from '@mantine/core';
import {
  IconBuildingStore,
  IconCalendarEvent,
  IconChartBar,
  IconConfetti,
  IconDashboard,
  IconIdBadge2,
  IconLogout,
  IconPackage,
  IconShieldLock,
  IconUsers,
} from '@tabler/icons-react';
import { Route, Routes, useLocation, useNavigate } from 'react-router-dom';
import type { DeepLinkPayload, UILanguage } from '@chatbox/shared';
import { apiFetch, MeResponse, setCsrfToken } from './api';
import { DockableChatAssistant } from './components/DockableChatAssistant';
import {
  BookingsPage,
  CustomersPage,
  DashboardPage,
  InventoryPage,
  MembershipsPage,
  PartiesPage,
  ProductsPage,
  ReportsPage,
  UserAdminPage,
} from './pages/PortalPages';

const DEMO_QUICK_ACCOUNTS = [
  { username: 'ho.admin', role: 'Head Office (All-Centre Default)' },
  { username: 'cashier.noida', role: 'Front Office / Cashier (Noida Till-1)' },
  { username: 'manager.noida', role: 'Centre Manager (Noida)' },
  { username: 'crm.noida', role: 'CRM / Party Coordinator (Noida)' },
  { username: 'finance.national', role: 'Finance (National)' },
  { username: 'admin.maker', role: 'National / System Admin (Maker 1)' },
  { username: 'admin.checker', role: 'National / System Admin (Checker 2)' },
];

export function App() {
  const [me, setMe] = useState<MeResponse | null>(null);
  const [checkingAuth, setCheckingAuth] = useState(true);
  const [loginUser, setLoginUser] = useState('ho.admin');
  const [loginPwd, setLoginPwd] = useState('DemoLogin@2026');
  const [loginErr, setLoginErr] = useState<string | null>(null);
  const [loginBusy, setLoginBusy] = useState(false);

  // Portal & Chat State
  const [activeCentre, setActiveCentre] = useState<string>('ALL');
  const [language, setLanguage] = useState<UILanguage>('en');
  const [selectedRecordId, setSelectedRecordId] = useState<string | null>(null);
  const [chatOpen, setChatOpen] = useState(true);
  const [chatDocked, setChatDocked] = useState(true);

  const location = useLocation();
  const navigate = useNavigate();

  const fetchMe = async () => {
    try {
      const res = await apiFetch<MeResponse>('/api/auth/me');
      setCsrfToken(res.csrfToken);
      setMe(res);
      setActiveCentre(res.user.scope.nationalScope ? 'ALL' : res.user.scope.centreCodes[0] || 'NOIDA');
    } catch {
      setMe(null);
      setCsrfToken('');
    } finally {
      setCheckingAuth(false);
    }
  };

  useEffect(() => {
    fetchMe();
  }, []);

  const handleLogin = async (e: React.FormEvent) => {
    e.preventDefault();
    setLoginErr(null);
    setLoginBusy(true);
    try {
      const res = await apiFetch<{ user: any; csrfToken: string }>('/api/auth/login', {
        method: 'POST',
        body: JSON.stringify({ username: loginUser, password: loginPwd }),
      });
      setCsrfToken(res.csrfToken);
      await fetchMe();
    } catch (err: any) {
      setLoginErr(err.message);
    } finally {
      setLoginBusy(false);
    }
  };

  const handleLogout = async () => {
    try {
      await apiFetch('/api/auth/logout', { method: 'POST', body: JSON.stringify({}) });
    } catch {
      // ignore
    }
    setCsrfToken('');
    setMe(null);
    navigate('/');
  };

  const handleDeepLink = (link: DeepLinkPayload) => {
    if (link.filters.centre) {
      setActiveCentre(link.filters.centre);
    }
    const qs = new URLSearchParams(link.filters).toString();
    navigate(qs ? `${link.route}?${qs}` : link.route);
  };

  if (checkingAuth) {
    return (
      <Center h="100vh">
        <Loader size="lg" />
      </Center>
    );
  }

  // Login Screen
  if (!me) {
    return (
      <Center mih="100vh" bg="gray.1" p="md">
        <Container size={440} w="100%">
          <Card withBorder shadow="md" radius="md" p="xl">
            <Group justify="space-between" mb="xs">
              <Badge color="orange" variant="filled">
                MOCK PORTAL • DEMO DATA
              </Badge>
              <Badge color="indigo" variant="light">
                Stage 1 Local CPU
              </Badge>
            </Group>
            <Title order={2} mb={4}>
              Staff Sign In
            </Title>
            <Text size="xs" c="dimmed" mb="md">
              Named staff logins only (POS-BR-001). Server-side PostgreSQL sessions + Argon2id.
            </Text>

            {loginErr && (
              <Alert color="red" mb="md">
                {loginErr}
              </Alert>
            )}

            <form onSubmit={handleLogin}>
              <Stack gap="sm">
                <TextInput
                  label="Staff Username"
                  required
                  value={loginUser}
                  onChange={(e) => setLoginUser(e.currentTarget.value)}
                />
                <PasswordInput
                  label="Password"
                  required
                  value={loginPwd}
                  onChange={(e) => setLoginPwd(e.currentTarget.value)}
                />
                <Button type="submit" loading={loginBusy} fullWidth mt="xs">
                  Sign In to Admin Portal
                </Button>
              </Stack>
            </form>

            <Divider label="Quick-Select DEMO Test Role" labelPosition="center" my="md" />
            <Stack gap={4}>
              {DEMO_QUICK_ACCOUNTS.map((acct) => (
                <Button
                  key={acct.username}
                  variant="subtle"
                  size="compact-xs"
                  justify="space-between"
                  onClick={() => {
                    setLoginUser(acct.username);
                    setLoginPwd('DemoLogin@2026');
                  }}
                >
                  <span>
                    <b>{acct.username}</b> — {acct.role}
                  </span>
                </Button>
              ))}
            </Stack>
          </Card>
        </Container>
      </Center>
    );
  }

  const centreSelectOptions = [
    ...(me.user.scope.nationalScope ? [{ value: 'ALL', label: 'All Centres (National)' }] : []),
    ...me.allowedCentres.map((c) => ({ value: c.code, label: `${c.code} — ${c.city}` })),
  ];

  const pageProps = {
    user: me.user,
    activeCentre,
    asOfDate: me.asOfDate,
    selectedRecordId,
    onSelectRecord: setSelectedRecordId,
  };

  const navItems = [
    { label: 'Dashboard', to: '/', icon: <IconDashboard size={17} />, show: true },
    {
      label: 'Bookings',
      to: '/bookings',
      icon: <IconCalendarEvent size={17} />,
      show:
        me.user.permissions.includes('REPORT_CENTRE_ORDERS') ||
        me.user.permissions.includes('REPORT_PARTY_EVENTS_CENTRE'),
    },
    {
      label: 'Parties & Events',
      to: '/parties',
      icon: <IconConfetti size={17} />,
      show:
        me.user.permissions.includes('REPORT_PARTY_EVENTS_CENTRE') ||
        me.user.permissions.includes('REPORT_PARTY_EVENTS_ASSIGNED'),
    },
    {
      label: 'Customers',
      to: '/customers',
      icon: <IconUsers size={17} />,
      show:
        me.user.permissions.includes('REPORT_MEMBERSHIP_LOOKUP') ||
        me.user.permissions.includes('REPORT_REVENUE_CENTRE'),
    },
    {
      label: 'Memberships',
      to: '/memberships',
      icon: <IconIdBadge2 size={17} />,
      show:
        me.user.permissions.includes('REPORT_MEMBERSHIPS_SUMMARY') ||
        me.user.permissions.includes('REPORT_MEMBERSHIP_LOOKUP'),
    },
    { label: 'Products Catalogue', to: '/products', icon: <IconBuildingStore size={17} />, show: true },
    {
      label: 'Inventory',
      to: '/inventory',
      icon: <IconPackage size={17} />,
      show: me.user.permissions.includes('REPORT_INVENTORY_CENTRE'),
    },
    {
      label: 'Revenue Reports',
      to: '/reports',
      icon: <IconChartBar size={17} />,
      show: me.user.permissions.includes('REPORT_REVENUE_CENTRE'),
    },
    {
      label: 'User Admin (ADM19)',
      to: '/user-admin',
      icon: <IconShieldLock size={17} />,
      show: me.user.permissions.includes('ADM19_USER_ADMIN_INITIATE'),
    },
  ];

  return (
    <AppShell
      header={{ height: 56 }}
      navbar={{ width: 225, breakpoint: 'sm' }}
      aside={
        chatOpen && chatDocked
          ? { width: 440, breakpoint: 'md' }
          : undefined
      }
      padding="md"
    >
      <AppShell.Header>
        <Group h="100%" px="md" justify="space-between" wrap="nowrap">
          <Group gap="sm" wrap="nowrap">
            <Title order={4}>Entertainment Centres Admin</Title>
            <Badge color="gray" variant="outline">
              MOCK PORTAL (Read-Only Shell)
            </Badge>
            {me.datasetTag === 'DEMO' && (
              <Badge color="orange" variant="filled">
                DEMO DATA ({me.asOfDate})
              </Badge>
            )}
          </Group>

          <Group gap="sm" wrap="nowrap">
            <Select
              size="xs"
              w={210}
              value={activeCentre}
              onChange={(v) => v && setActiveCentre(v)}
              data={centreSelectOptions}
            />
            <Box ta="right">
              <Text size="xs" fw={700} lh={1.2}>
                {me.user.displayName}
              </Text>
              <Text size="11px" c="dimmed" lh={1.2}>
                {me.user.roleLabel}
              </Text>
            </Box>
            <Button
              size="xs"
              variant="light"
              color="red"
              leftSection={<IconLogout size={14} />}
              onClick={handleLogout}
            >
              Logout
            </Button>
          </Group>
        </Group>
      </AppShell.Header>

      <AppShell.Navbar p="xs">
        <Stack gap={2}>
          {navItems
            .filter((n) => n.show)
            .map((item) => (
              <NavLink
                key={item.to}
                label={item.label}
                leftSection={item.icon}
                active={location.pathname === item.to}
                onClick={() => {
                  setSelectedRecordId(null);
                  navigate(item.to);
                }}
              />
            ))}
        </Stack>
      </AppShell.Navbar>

      <AppShell.Main bg="gray.0">
        <Routes>
          <Route path="/" element={<DashboardPage {...pageProps} />} />
          <Route path="/bookings" element={<BookingsPage {...pageProps} />} />
          <Route path="/parties" element={<PartiesPage {...pageProps} />} />
          <Route path="/customers" element={<CustomersPage {...pageProps} />} />
          <Route path="/memberships" element={<MembershipsPage {...pageProps} />} />
          <Route path="/products" element={<ProductsPage />} />
          <Route path="/inventory" element={<InventoryPage {...pageProps} />} />
          <Route path="/reports" element={<ReportsPage {...pageProps} />} />
          <Route path="/user-admin" element={<UserAdminPage {...pageProps} />} />
        </Routes>
      </AppShell.Main>

      {chatOpen && chatDocked ? (
        <AppShell.Aside>
          <DockableChatAssistant
            isOpen={chatOpen}
            setIsOpen={setChatOpen}
            isDocked={chatDocked}
            setIsDocked={setChatDocked}
            activeCentre={activeCentre}
            setActiveCentre={setActiveCentre}
            allowedCentres={me.allowedCentres}
            hasNationalScope={me.user.scope.nationalScope}
            language={language}
            setLanguage={setLanguage}
            currentPage={location.pathname}
            selectedRecordId={selectedRecordId}
            onNavigateDeepLink={handleDeepLink}
          />
        </AppShell.Aside>
      ) : (
        <DockableChatAssistant
          isOpen={chatOpen}
          setIsOpen={setChatOpen}
          isDocked={chatDocked}
          setIsDocked={setChatDocked}
          activeCentre={activeCentre}
          setActiveCentre={setActiveCentre}
          allowedCentres={me.allowedCentres}
          hasNationalScope={me.user.scope.nationalScope}
          language={language}
          setLanguage={setLanguage}
          currentPage={location.pathname}
          selectedRecordId={selectedRecordId}
          onNavigateDeepLink={handleDeepLink}
        />
      )}
    </AppShell>
  );
}
