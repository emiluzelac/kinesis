import { useState } from 'react';
import {
  Field as HUIField,
  Label as HUILabel,
  Description as HUIDescription,
  Fieldset as HUIFieldset,
  Legend as HUILegend,
  Input as HUIInput,
  Textarea as HUITextarea,
  Select as HUISelect,
  Checkbox as HUICheckbox,
  Switch as HUISwitch,
  type FieldProps as HUIFieldProps,
  type LabelProps as HUILabelProps,
  type DescriptionProps as HUIDescriptionProps,
  type FieldsetProps as HUIFieldsetProps,
  type LegendProps as HUILegendProps,
  type InputProps as HUIInputProps,
  type TextareaProps as HUITextareaProps,
  type SelectProps as HUISelectProps,
  type CheckboxProps as HUICheckboxProps,
  type SwitchProps as HUISwitchProps,
} from '@headlessui/react';
import { AltArrowDownLinear, MinusSquareBold, UnreadLinear } from '@emiluzelac/icona';
import { cva, type VariantProps } from 'class-variance-authority';
import { composeClass } from '../../lib/cn';

export function Field({ className, children, ...props }: HUIFieldProps) {
  const [error, setError] = useState('');
  return (
    <HUIField
      {...props}
      className={composeClass('space-y-1', className)}
      onInvalidCapture={(event) => {
        const control = event.target;
        if (
          !(
            control instanceof HTMLInputElement ||
            control instanceof HTMLSelectElement ||
            control instanceof HTMLTextAreaElement
          )
        )
          return;
        // Keep constraint validation, but replace the browser's validation bubble.
        event.preventDefault();
        setError(control.validationMessage);
        if (control === control.form?.querySelector(':invalid')) control.focus();
      }}
      onInput={() => setError('')}
    >
      {(state) => (
        <>
          {typeof children === 'function' ? children(state) : children}
          {error && (
            <HUIDescription role="alert" className="field-feedback">
              {error}
            </HUIDescription>
          )}
        </>
      )}
    </HUIField>
  );
}

export function Label({ className, ...props }: HUILabelProps) {
  return (
    <HUILabel {...props} className={composeClass('block text-sm/6 font-medium text-foreground', className)} />
  );
}

export function Description({ className, ...props }: HUIDescriptionProps) {
  return <HUIDescription {...props} className={composeClass('text-xs/5 text-muted-foreground', className)} />;
}

export function Fieldset({ className, ...props }: HUIFieldsetProps) {
  return (
    <HUIFieldset {...props} className={composeClass('space-y-5 rounded-xl glass-flat p-5', className)} />
  );
}

export function Legend({ className, ...props }: HUILegendProps) {
  return (
    <HUILegend {...props} className={composeClass('text-sm/6 font-semibold text-foreground', className)} />
  );
}

export function Input({ className, ...props }: HUIInputProps) {
  return (
    <HUIInput
      {...props}
      className={composeClass(
        [
          'block w-full rounded-lg glass-flat px-3 py-1.5 text-sm/6 text-foreground placeholder:text-muted-foreground',
          'focus:not-data-focus:outline-none data-focus:outline-2 data-focus:outline-primary',
          'data-invalid:border-destructive data-invalid:data-focus:outline-destructive',
          'data-disabled:cursor-not-allowed data-disabled:opacity-50',
        ].join(' '),
        className,
      )}
    />
  );
}

export function Textarea({ className, ...props }: HUITextareaProps) {
  return (
    <HUITextarea
      {...props}
      className={composeClass(
        [
          'block w-full resize-y rounded-lg glass-flat px-3 py-1.5 text-sm/6 text-foreground placeholder:text-muted-foreground',
          'focus:not-data-focus:outline-none data-focus:outline-2 data-focus:outline-primary',
          'data-invalid:border-destructive',
        ].join(' '),
        className,
      )}
    />
  );
}

export function Select({ className, children, ...props }: HUISelectProps) {
  return (
    <div className="relative">
      <HUISelect
        {...props}
        className={composeClass(
          [
            'block w-full cursor-pointer appearance-none rounded-lg glass-flat py-1.5 pr-9 pl-3 text-sm/6 text-foreground',
            'bg-transparent *:bg-card *:text-card-foreground',
            'data-hover:border-foreground/25',
            'focus:not-data-focus:outline-none data-focus:outline-2 data-focus:outline-primary',
          ].join(' '),
          className,
        )}
      >
        {children}
      </HUISelect>
      <AltArrowDownLinear
        className="pointer-events-none absolute top-1/2 right-2.5 size-4 -translate-y-1/2 text-muted-foreground"
        aria-hidden="true"
      />
    </div>
  );
}

export function Checkbox({ className, ...props }: HUICheckboxProps) {
  return (
    <HUICheckbox
      {...props}
      className={composeClass(
        [
          'group flex size-5 shrink-0 cursor-pointer items-center justify-center rounded-md border border-foreground/40 bg-transparent transition',
          'focus:not-data-focus:outline-none data-focus:outline-2 data-focus:outline-primary',
          'data-checked:border-primary data-checked:bg-primary',
          'data-indeterminate:border-transparent data-indeterminate:bg-transparent',
        ].join(' '),
        className,
      )}
    >
      <UnreadLinear
        data-slot="check-icon"
        className="hidden size-5 shrink-0 text-primary-foreground group-data-checked:not-group-data-indeterminate:block"
      />
      <MinusSquareBold
        data-slot="indeterminate-icon"
        className="hidden size-6 shrink-0 text-primary group-data-indeterminate:block"
      />
    </HUICheckbox>
  );
}

const switchVariants = cva(
  [
    'group relative flex shrink-0 cursor-pointer rounded-full border-0 bg-input p-1 transition-colors duration-200 ease-in-out',
    'focus:not-data-focus:outline-none data-focus:outline-2 data-focus:outline-primary',
    'data-checked:bg-primary',
  ],
  {
    variants: {
      size: {
        sm: 'h-5 w-9',
        default: 'h-6 w-11',
      },
    },
    defaultVariants: {
      size: 'sm',
    },
  },
);

const knobVariants = cva(
  [
    'pointer-events-none inline-block translate-x-0 rounded-full bg-foreground shadow-sm ring-0',
    'transition duration-200 ease-in-out group-data-checked:bg-primary-foreground',
  ],
  {
    variants: {
      size: {
        sm: 'size-3 group-data-checked:translate-x-4',
        default: 'size-4 group-data-checked:translate-x-5',
      },
    },
    defaultVariants: {
      size: 'sm',
    },
  },
);

export type SwitchProps = HUISwitchProps & VariantProps<typeof switchVariants>;

export function Switch({ className, size, ...props }: SwitchProps) {
  return (
    <HUISwitch {...props} className={composeClass(switchVariants({ size }), className)}>
      <span aria-hidden="true" className={knobVariants({ size })} />
    </HUISwitch>
  );
}
