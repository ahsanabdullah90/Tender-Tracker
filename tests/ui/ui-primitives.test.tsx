import { describe, it, expect, vi } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import {
  Button,
  Chip,
  Panel,
  Tabs,
  DeadlineChip,
  EmptyState,
  Dialog,
  DetailModal,
  MenuButton,
  SlideOver,
  Popover,
  IconButton,
  LinkButton,
  ScoreMeter,
  deadlineUrgency
} from '../../src/client/ui/index.js';

describe('UI Primitives (src/ui/index.tsx)', () => {
  describe('Button', () => {
    it('renders with text and handles clicks', async () => {
      const user = userEvent.setup();
      const handleClick = vi.fn();
      render(<Button onClick={handleClick}>Click Me</Button>);

      const btn = screen.getByRole('button', { name: 'Click Me' });
      expect(btn).toBeInTheDocument();
      await user.click(btn);
      expect(handleClick).toHaveBeenCalledTimes(1);
    });

    it('applies variant and size styles properly', () => {
      const { rerender } = render(
        <Button variant="danger" size="sm">
          Danger
        </Button>
      );
      expect(screen.getByRole('button')).toHaveClass('text-danger');

      rerender(<Button variant="primary">Primary</Button>);
      expect(screen.getByRole('button')).toHaveClass('bg-accent');
    });

    it('respects disabled state', async () => {
      const user = userEvent.setup();
      const handleClick = vi.fn();
      render(
        <Button disabled onClick={handleClick}>
          Disabled
        </Button>
      );

      const btn = screen.getByRole('button');
      expect(btn).toBeDisabled();
      await user.click(btn);
      expect(handleClick).not.toHaveBeenCalled();
    });
  });

  describe('Chip', () => {
    it('renders with various tones', () => {
      const { rerender } = render(<Chip tone="ok">Active</Chip>);
      expect(screen.getByText('Active')).toHaveClass('text-ok');

      rerender(<Chip tone="danger">Expired</Chip>);
      expect(screen.getByText('Expired')).toHaveClass('text-danger');
    });
  });

  describe('Panel', () => {
    it('renders container children', () => {
      render(
        <Panel>
          <p>Inside Panel</p>
        </Panel>
      );
      expect(screen.getByText('Inside Panel')).toBeInTheDocument();
    });
  });

  describe('Tabs', () => {
    it('renders tabs with counts and triggers onChange', async () => {
      const user = userEvent.setup();
      const handleChange = vi.fn();
      const items = [
        { id: 'all', label: 'All Tenders', count: 42 },
        { id: 'saved', label: 'Saved' }
      ];

      render(<Tabs items={items} value="all" onChange={handleChange} label="Tender Filter Tabs" />);

      expect(screen.getByRole('tablist', { name: 'Tender Filter Tabs' })).toBeInTheDocument();
      expect(screen.getByText('42')).toBeInTheDocument();

      const savedTab = screen.getByRole('tab', { name: /Saved/ });
      await user.click(savedTab);
      expect(handleChange).toHaveBeenCalledWith('saved');
    });
  });

  describe('DeadlineChip', () => {
    it('renders "No deadline stated" when date is null', () => {
      render(<DeadlineChip closingDate={null} />);
      expect(screen.getByText('No deadline stated')).toBeInTheDocument();
    });

    it('renders "Closed" when date is in the past', () => {
      const pastDate = new Date(Date.now() - 3600000).toISOString();
      render(<DeadlineChip closingDate={pastDate} />);
      expect(screen.getByText('Closed')).toBeInTheDocument();
    });

    it('renders danger tone under 24 hours', () => {
      const closingSoon = new Date(Date.now() + 10 * 3600000).toISOString();
      render(<DeadlineChip closingDate={closingSoon} />);
      const chip = screen.getByText(/Closes in \d+h/);
      expect(chip).toHaveClass('text-danger');
    });

    it('renders days when closing in 48+ hours', () => {
      const closingDays = new Date(Date.now() + 72 * 3600000).toISOString();
      render(<DeadlineChip closingDate={closingDays} />);
      expect(screen.getByText(/Closes in \d+ days/)).toBeInTheDocument();
    });

    it('renders amber with a "Soon" prefix for screen readers under 72 hours (4.4)', () => {
      const closing = new Date(Date.now() + 47.5 * 3600000).toISOString();
      render(<DeadlineChip closingDate={closing} />);
      const chip = screen.getByText(/Closes in \d+h/);
      expect(chip).toHaveClass('text-warn');
      expect(chip).toHaveTextContent(/^Soon: Closes in 47h$/);
      expect(chip.querySelector('svg')).not.toBeNull();
    });

    it('says "Urgent" in text under 24 hours, not only in colour (4.4)', () => {
      const closing = new Date(Date.now() + 5.5 * 3600000).toISOString();
      render(<DeadlineChip closingDate={closing} />);
      expect(screen.getByText(/Closes in 5h/)).toHaveTextContent(/^Urgent: Closes in 5h$/);
    });

    it('deadlineUrgency bands deadlines at 24 and 72 hours', () => {
      const now = Date.parse('2026-12-02T00:00:00Z');
      expect(deadlineUrgency('2026-12-02T10:00:00Z', now)).toBe('urgent');
      expect(deadlineUrgency('2026-12-04T10:00:00Z', now)).toBe('soon');
      expect(deadlineUrgency('2026-12-06T10:00:00Z', now)).toBeNull();
      expect(deadlineUrgency('2026-12-01T10:00:00Z', now)).toBeNull();
      expect(deadlineUrgency(null, now)).toBeNull();
    });
  });

  describe('ScoreMeter, LinkButton and IconButton (4.4)', () => {
    it('ScoreMeter shows a clamped bar and the percentage', () => {
      const { container } = render(<ScoreMeter score={140} />);
      expect(screen.getByText(/100%/)).toHaveTextContent('Match 100%');
      expect(container.querySelector<HTMLElement>('[style]')!.style.width).toBe('100%');
    });

    it('LinkButton is a link that looks like a button', () => {
      render(
        <LinkButton href="/api/export/csv" download>
          Export CSV
        </LinkButton>
      );
      const link = screen.getByRole('link', { name: 'Export CSV' });
      expect(link).toHaveAttribute('href', '/api/export/csv');
      expect(link.className).toContain('h-10');
    });

    it('IconButton needs a label, which names it and is its tooltip, and is at least 32px', () => {
      render(
        <IconButton label="Keyboard shortcuts" size="sm">
          <svg />
        </IconButton>
      );
      const btn = screen.getByRole('button', { name: 'Keyboard shortcuts' });
      expect(btn).toHaveAttribute('title', 'Keyboard shortcuts');
      expect(btn.className).toContain('h-8 w-8');
    });

    it('Button link variant renders as inline text', () => {
      render(
        <Button variant="link" size="inline">
          Show closed
        </Button>
      );
      expect(screen.getByRole('button', { name: 'Show closed' }).className).toContain('hover:underline');
    });
  });

  describe('EmptyState', () => {
    it('renders title, body, and action button', () => {
      render(
        <EmptyState
          title="No Results Found"
          body="Try broadening your search criteria."
          action={<Button>Reset</Button>}
        />
      );

      expect(screen.getByText('No Results Found')).toBeInTheDocument();
      expect(screen.getByText('Try broadening your search criteria.')).toBeInTheDocument();
      expect(screen.getByRole('button', { name: 'Reset' })).toBeInTheDocument();
    });
  });

  describe('Dialog', () => {
    it('renders dialog when open is true and handles Escape and Close', async () => {
      const user = userEvent.setup();
      const handleClose = vi.fn();

      const { rerender } = render(
        <Dialog open={true} onClose={handleClose} title="Confirm Delete">
          <p>Are you sure?</p>
        </Dialog>
      );

      const dialog = screen.getByRole('dialog', { name: 'Confirm Delete' });
      expect(dialog).toBeInTheDocument();
      expect(dialog).toHaveAttribute('aria-modal', 'true');
      expect(dialog.getAttribute('aria-labelledby')).toBeTruthy();
      expect(screen.getByText('Are you sure?')).toBeInTheDocument();

      // Click close icon button
      const closeBtn = screen.getByRole('button', { name: 'Close' });
      await user.click(closeBtn);
      expect(handleClose).toHaveBeenCalledTimes(1);

      // Press non-Escape key, should not trigger close
      fireEvent.keyDown(window, { key: 'Tab' });
      expect(handleClose).toHaveBeenCalledTimes(1);

      // Press Escape key
      fireEvent.keyDown(window, { key: 'Escape' });
      expect(handleClose).toHaveBeenCalledTimes(2);

      // Unrender when open=false
      rerender(
        <Dialog open={false} onClose={handleClose} title="Confirm Delete">
          <p>Are you sure?</p>
        </Dialog>
      );
      expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    });
  });

  describe('SlideOver', () => {
    it('renders slide over panel when open and handles escape', async () => {
      const user = userEvent.setup();
      const handleClose = vi.fn();

      const { rerender } = render(
        <SlideOver open={true} onClose={handleClose} title="Tender Details">
          <div>RFP Specs</div>
        </SlideOver>
      );

      const slideOver = screen.getByRole('dialog', { name: 'Tender Details' });
      expect(slideOver).toBeInTheDocument();
      expect(slideOver).toHaveAttribute('aria-modal', 'true');
      expect(slideOver.getAttribute('aria-labelledby')).toBeTruthy();
      expect(screen.getByText('RFP Specs')).toBeInTheDocument();

      const closeBtn = screen.getByRole('button', { name: 'Close' });
      await user.click(closeBtn);
      expect(handleClose).toHaveBeenCalledTimes(1);

      rerender(
        <SlideOver open={false} onClose={handleClose} title="Tender Details">
          <div>RFP Specs</div>
        </SlideOver>
      );
      expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    });
  });

  describe('DetailModal', () => {
    it('renders a labelled centred modal that closes on the Close button and Escape', async () => {
      const user = userEvent.setup();
      const handleClose = vi.fn();
      render(
        <DetailModal open={true} onClose={handleClose} title="Tender popup" testId="detail-modal">
          <div>Summary text</div>
        </DetailModal>
      );
      const modal = screen.getByRole('dialog', { name: 'Tender popup' });
      expect(modal).toHaveAttribute('aria-modal', 'true');
      expect(modal).toHaveAttribute('data-testid', 'detail-modal');
      expect(screen.getByText('Summary text')).toBeInTheDocument();
      await user.click(screen.getByRole('button', { name: 'Close' }));
      await user.keyboard('{Escape}');
      expect(handleClose).toHaveBeenCalledTimes(2);
    });
  });

  describe('MenuButton placement', () => {
    it('places the menu with fixed coordinates inside the window, and Escape closes only the menu', async () => {
      const user = userEvent.setup();
      const handleClose = vi.fn();
      render(
        <DetailModal open={true} onClose={handleClose} title="Tender popup">
          <MenuButton
            label="More actions"
            triggerContent="More"
            items={[{ id: 'a', label: 'Fetch documents', onSelect: vi.fn() }]}
          />
        </DetailModal>
      );
      await user.click(screen.getByRole('button', { name: 'More actions' }));
      const menu = screen.getByRole('menu', { name: 'More actions' });
      expect(menu.style.position).toBe('fixed');
      expect(Number.parseFloat(menu.style.left)).toBeGreaterThanOrEqual(0);
      expect(screen.getByRole('menuitem', { name: 'Fetch documents' })).toHaveFocus();
      await user.keyboard('{Escape}');
      expect(screen.queryByRole('menu')).not.toBeInTheDocument();
      expect(handleClose).not.toHaveBeenCalled();
    });
  });

  describe('Popover', () => {
    it('toggles open and closes on trigger click or option select', async () => {
      const user = userEvent.setup();

      render(
        <Popover trigger={({ toggle }) => <button onClick={toggle}>Menu</button>}>
          {close => <button onClick={close}>Action 1</button>}
        </Popover>
      );

      const trigger = screen.getByText('Menu');
      expect(screen.queryByText('Action 1')).not.toBeInTheDocument();

      await user.click(trigger);
      expect(screen.getByText('Action 1')).toBeInTheDocument();

      await user.click(screen.getByText('Action 1'));
      expect(screen.queryByText('Action 1')).not.toBeInTheDocument();
    });

    it('closes Popover on Escape key and supports align="end"', async () => {
      const user = userEvent.setup();

      render(
        <div>
          <button>Outside</button>
          <Popover align="end" trigger={({ toggle }) => <button onClick={toggle}>AlignedMenu</button>}>
            {() => <span>Dropdown Content</span>}
          </Popover>
        </div>
      );

      const trigger = screen.getByText('AlignedMenu');
      await user.click(trigger);
      expect(screen.getByText('Dropdown Content')).toBeInTheDocument();

      // Press non-Escape key, should not close
      fireEvent.keyDown(document, { key: 'ArrowDown' });
      expect(screen.getByText('Dropdown Content')).toBeInTheDocument();

      // Press Escape
      fireEvent.keyDown(document, { key: 'Escape' });
      expect(screen.queryByText('Dropdown Content')).not.toBeInTheDocument();

      // Reopen and click outside
      await user.click(trigger);
      expect(screen.getByText('Dropdown Content')).toBeInTheDocument();
      fireEvent.mouseDown(screen.getByText('Outside'));
      expect(screen.queryByText('Dropdown Content')).not.toBeInTheDocument();
    });
  });
});
