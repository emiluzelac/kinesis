import {
  TabGroup as HUITabGroup,
  TabList as HUITabList,
  Tab as HUITab,
  TabPanels as HUITabPanels,
  TabPanel as HUITabPanel,
  Disclosure as HUIDisclosure,
  DisclosureButton as HUIDisclosureButton,
  DisclosurePanel as HUIDisclosurePanel,
  Menu as HUIMenu,
  MenuButton as HUIMenuButton,
  MenuItem as HUIMenuItem,
  MenuItems as HUIMenuItems,
  MenuSeparator as HUIMenuSeparator,
  type TabProps,
  type TabListProps,
  type TabPanelProps,
  type TabPanelsProps,
  type DisclosureButtonProps,
  type DisclosurePanelProps,
  type MenuButtonProps,
  type MenuItemsProps,
  type MenuItemProps,
  type MenuSeparatorProps,
} from '@headlessui/react';
import {
  Children,
  createContext,
  isValidElement,
  useContext,
  type ComponentProps,
  type ElementType,
  type ReactNode,
} from 'react';
import { AltArrowDownLinear } from '@emiluzelac/icona';
import { cn, composeClass } from '../../lib/cn';

export const TabGroup = HUITabGroup;

export function TabList({ className, ...props }: TabListProps) {
  return (
    <HUITabList
      {...props}
      className={composeClass('inline-flex items-center gap-1 rounded-full glass-flat p-1', className)}
    />
  );
}

export function Tab({ className, ...props }: TabProps) {
  return (
    <HUITab
      {...props}
      className={composeClass(
        [
          'cursor-pointer whitespace-nowrap shrink-0 rounded-full px-3.5 py-1 text-xs/5 font-semibold text-muted-foreground transition',
          'focus:not-data-focus:outline-none data-focus:outline-2 data-focus:outline-primary',
          'data-hover:bg-foreground/5 data-hover:text-foreground',
          'data-selected:bg-primary data-selected:text-primary-foreground data-selected:data-hover:bg-primary',
        ].join(' '),
        className,
      )}
    />
  );
}

export function TabPanels({ className, ...props }: TabPanelsProps) {
  return <HUITabPanels {...props} className={composeClass('mt-3', className)} />;
}

export function TabPanel({ className, ...props }: TabPanelProps) {
  return <HUITabPanel {...props} className={composeClass('focus:outline-none', className)} />;
}

export function Summary({ children, className, ...props }: ComponentProps<'summary'>) {
  return (
    <summary {...props} className={cn('disclosure-summary', className)}>
      {children}
      <AltArrowDownLinear className="disclosure-arrow" size={18} />
    </summary>
  );
}

export const Disclosure = HUIDisclosure;

export function DisclosureButton({ className, ...props }: DisclosureButtonProps) {
  return (
    <HUIDisclosureButton
      {...props}
      className={composeClass(
        [
          'group flex w-full cursor-pointer items-center justify-between text-left text-sm/6 font-medium text-foreground',
          'focus:not-data-focus:outline-none data-focus:outline-2 data-focus:outline-primary',
        ].join(' '),
        className,
      )}
    />
  );
}

export function DisclosurePanel({ className, ...props }: DisclosurePanelProps) {
  return (
    <HUIDisclosurePanel
      {...props}
      className={composeClass('mt-2 text-sm/6 text-muted-foreground', className)}
    />
  );
}

export const Menu = HUIMenu;

export function MenuButton({ className, ...props }: MenuButtonProps) {
  return (
    <HUIMenuButton
      {...props}
      className={composeClass(
        [
          'inline-flex cursor-pointer items-center gap-2 whitespace-nowrap shrink-0 rounded-md glass-flat px-3 py-1.5 text-sm/5 font-semibold text-foreground',
          'focus:not-data-focus:outline-none data-focus:outline-2 data-focus:outline-primary',
          'data-hover:bg-foreground/5 data-open:bg-foreground/5',
        ].join(' '),
        className,
      )}
    />
  );
}

export function MenuItems({ className, ...props }: MenuItemsProps) {
  return (
    <HUIMenuItems
      anchor="bottom end"
      transition
      {...props}
      className={composeClass(
        [
          'z-50 min-w-44 origin-top-right rounded-xl glass p-1 text-sm/6 text-foreground',
          'transition duration-100 ease-out [--anchor-gap:--spacing(1)]',
          'focus:outline-none data-closed:scale-95 data-closed:opacity-0',
        ].join(' '),
        className,
      )}
    />
  );
}

export function MenuItem<T extends ElementType = 'button'>(props: MenuItemProps<T>) {
  const { className, ...rest } = props as MenuItemProps<'button'>;
  return (
    <HUIMenuItem
      as="button"
      {...rest}
      className={composeClass(
        [
          'group flex w-full cursor-pointer items-center gap-2 rounded-lg px-3 py-1.5 text-left text-sm',
          'data-focus:bg-foreground/10',
        ].join(' '),
        className,
      )}
    />
  );
}

export function MenuSeparator({ className, ...props }: MenuSeparatorProps) {
  return <HUIMenuSeparator {...props} className={composeClass('my-1 h-px bg-border', className)} />;
}

export function Separator({ className }: { className?: string }) {
  return <div role="separator" className={cn('my-2 h-px bg-border', className)} />;
}

type Align = 'left' | 'right' | 'center';
const alignClass = (align: Align) =>
  align === 'right' ? 'text-right' : align === 'center' ? 'text-center' : undefined;
type DivProps = Omit<ComponentProps<'div'>, 'className'> & { className?: string };

// Reuse the table headers as inline labels in a narrow column.
const ColumnLabels = createContext<ReactNode[]>([]);
const CellLabel = createContext<ReactNode>(null);

export function DataList({ className, columns, style, ...props }: DivProps & { columns: string }) {
  const header = Children.toArray(props.children).find(
    (node) => isValidElement(node) && node.type === DataListHeader,
  );
  const labels = isValidElement<DivProps>(header)
    ? Children.map(header.props.children, (column) =>
        isValidElement<DivProps>(column) ? column.props.children : null,
      )
    : null;
  return (
    <ColumnLabels.Provider value={labels ?? []}>
      <div
        role="region"
        aria-label={props['aria-label'] ?? 'Scrollable data table'}
        tabIndex={0}
        className="data-region w-full overflow-x-auto"
      >
        <div
          role="table"
          {...props}
          style={{ gridTemplateColumns: columns, ...style }}
          className={cn('grid min-w-[640px] gap-x-4 text-sm', className)}
        />
      </div>
    </ColumnLabels.Provider>
  );
}

export function DataListHeader({ className, ...props }: DivProps) {
  return (
    <div
      role="row"
      {...props}
      className={cn(
        'col-span-full grid grid-cols-subgrid border-b border-border',
        'text-xs font-medium text-muted-foreground',
        className,
      )}
    />
  );
}

export function DataListColumn({ className, align = 'left', ...props }: DivProps & { align?: Align }) {
  return <div role="columnheader" {...props} className={cn(alignClass(align), className)} />;
}

export function DataListRow({ className, children, ...props }: DivProps) {
  const labels = useContext(ColumnLabels);
  return (
    <div
      role="row"
      {...props}
      className={cn(
        'col-span-full grid grid-cols-subgrid items-center border-b border-border last:border-b-0',
        className,
      )}
    >
      {Children.map(children, (cell, index) => (
        <CellLabel.Provider value={labels[index]}>{cell}</CellLabel.Provider>
      ))}
    </div>
  );
}

export function DataListCell({ className, align = 'left', ...props }: DivProps & { align?: Align }) {
  const label = useContext(CellLabel);
  return (
    <div role="cell" {...props} className={cn(alignClass(align), className)}>
      {label && (
        <span aria-hidden="true" className="cell-label">
          {label}
        </span>
      )}
      {props.children}
    </div>
  );
}
