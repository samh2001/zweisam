/** Kopf der Finanzen: eine gemeinsame Ansicht, alles Einzelne steckt im Drei-Punkte-Menü. */
import { useLocation, useNavigate } from 'react-router-dom';
import { PageHead } from '../../shell/Shell';
import { useHidden } from '../../lib/hidden';
import { Menu, type MenuItem } from '../../ui/kit';
import { OfficeHub } from '../office/Office';

const VIEWS = [
  { path: '/finanzen', label: 'Alles zusammen', icon: 'wallet' },
  { path: '/finanzen/buchungen', label: 'Buchungen', icon: 'list' },
  { path: '/finanzen/planen', label: 'Planen', icon: 'target', hide: 'finance.plan' },
  { path: '/finanzen/belege', label: 'Belege', icon: 'receipt', hide: 'finance.receipts' },
];

export function FinHead({ title, items = [] }: { title?: string; items?: MenuItem[] }) {
  const nav = useNavigate();
  const { pathname } = useLocation();
  const hidden = useHidden();
  const menu = (
    <Menu
      items={[
        ...VIEWS.map((v) => {
          const on = v.path === '/finanzen' ? pathname === v.path : pathname.startsWith(v.path);
          return { label: v.label, icon: on ? 'check' : v.icon, onClick: () => nav(v.path), hidden: !on && !!v.hide && hidden(v.hide) };
        }),
        ...items,
      ]}
    />
  );
  return title ? <PageHead title={title} back="/finanzen" actions={menu} /> : <PageHead title="Büro" tabs={<OfficeHub />} actions={menu} />;
}
