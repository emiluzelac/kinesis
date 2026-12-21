import { useCallback, useEffect, useRef, useState } from 'react';
import { CheckCircleLinear, CloseLinear, DangerTriangleLinear, InfoCircleLinear } from '@emiluzelac/icona';
import { Description } from '@headlessui/react';
import { Button, Dialog, DialogPanel, DialogTitle } from './ui';

export interface Confirmation {
  title: string;
  file?: string;
  message: string;
  action: string;
  cancel?: string;
}

export function ConfirmDialog({
  request,
  resolve,
}: {
  request: Confirmation | null;
  resolve: (confirmed: boolean) => void;
}) {
  return (
    request && (
      <Dialog open onClose={() => resolve(false)} role="alertdialog" className="fixed inset-0">
        <DialogPanel className="confirm-dialog">
          <div className="confirm-heading">
            <DangerTriangleLinear size={24} />
            <DialogTitle>{request.title}</DialogTitle>
          </div>
          <Description as="div" id="confirm-description">
            {request.file && <strong>{request.file}</strong>}
            <p>{request.message}</p>
          </Description>
          <div className="confirm-buttons">
            <Button variant="secondary" autoFocus onClick={() => resolve(false)}>
              {request.cancel ?? 'Cancel'}
            </Button>
            <Button variant="destructive" onClick={() => resolve(true)}>
              {request.action}
            </Button>
          </div>
        </DialogPanel>
      </Dialog>
    )
  );
}

export function useConfirmation() {
  const [request, setRequest] = useState<Confirmation | null>(null);
  const pending = useRef<((answer: boolean) => void) | null>(null);
  const confirmAction = useCallback(
    (options: Confirmation) =>
      new Promise<boolean>((resolve) => {
        if (pending.current) return resolve(false);
        pending.current = resolve;
        setRequest(options);
      }),
    [],
  );
  const resolve = useCallback((answer: boolean) => {
    const respond = pending.current;
    pending.current = null;
    setRequest(null);
    respond?.(answer);
  }, []);
  useEffect(() => () => pending.current?.(false), []);
  return {
    confirmAction,
    cancelConfirmation: () => resolve(false),
    confirmation: <ConfirmDialog request={request} resolve={resolve} />,
  };
}

export function Notification({
  message,
  dismiss,
  tone,
}: {
  message: string;
  dismiss: () => void;
  tone: 'success' | 'error' | 'info';
}) {
  const [paused, setPaused] = useState(false);
  const Icon =
    tone === 'success' ? CheckCircleLinear : tone === 'error' ? DangerTriangleLinear : InfoCircleLinear;
  useEffect(() => {
    if (tone !== 'success' || paused) return;
    const timer = window.setTimeout(dismiss, 6500);
    return () => clearTimeout(timer);
  }, [tone, message, paused, dismiss]);
  return (
    <div
      className="app-notice"
      data-tone={tone}
      onPointerEnter={() => setPaused(true)}
      onPointerLeave={() => setPaused(false)}
      onFocus={() => setPaused(true)}
      onBlur={() => setPaused(false)}
    >
      <Icon size={21} />
      <span role="status" aria-live={tone === 'error' ? 'assertive' : 'polite'}>
        {message}
      </span>
      <button type="button" aria-label="Dismiss" title="Dismiss" onClick={dismiss}>
        <CloseLinear size={18} />
      </button>
    </div>
  );
}
