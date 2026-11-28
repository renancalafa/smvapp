import type { InputHTMLAttributes, SelectHTMLAttributes } from "react";
import {
  darkAlertError,
  darkBtnDanger,
  darkBtnPrimary,
  darkBtnSecondary,
  darkControl,
  darkHint,
  darkLabel,
} from "@/lib/ui/dark-surfaces";

type TextFieldProps = InputHTMLAttributes<HTMLInputElement> & {
  label: string;
  name: string;
  hint?: string;
};

export function TextField({ label, name, hint, className, ...props }: TextFieldProps) {
  return (
    <label className={darkLabel}>
      {label}
      <input name={name} className={`${darkControl}${className ? ` ${className}` : ""}`} {...props} />
      {hint && <span className={darkHint}>{hint}</span>}
    </label>
  );
}

type SelectOption = { value: string; label: string; disabled?: boolean };
type SelectOptionGroup = { label: string; options: SelectOption[] };

type SelectFieldProps = SelectHTMLAttributes<HTMLSelectElement> & {
  label: string;
  name: string;
  /** Opções soltas (ex.: placeholder). Combinável com `groups`. */
  options?: SelectOption[];
  /** Agrupamento acessível via `<optgroup>` (ex.: Mensalistas / Diaristas). */
  groups?: SelectOptionGroup[];
  hint?: string;
};

export function SelectField({
  label,
  name,
  options = [],
  groups,
  hint,
  className,
  ...props
}: SelectFieldProps) {
  return (
    <label className={darkLabel}>
      {label}
      <select name={name} className={`${darkControl}${className ? ` ${className}` : ""}`} {...props}>
        {options.map((option) => (
          <option
            key={option.value || "__empty__"}
            value={option.value}
            disabled={option.disabled}
            className="bg-smv-navy text-smv-cream"
          >
            {option.label}
          </option>
        ))}
        {groups?.map((group) => (
          <optgroup key={group.label} label={group.label} className="bg-smv-navy text-smv-cream">
            {group.options.map((option) => (
              <option
                key={option.value}
                value={option.value}
                disabled={option.disabled}
                className="bg-smv-navy text-smv-cream"
              >
                {option.label}
              </option>
            ))}
          </optgroup>
        ))}
      </select>
      {hint && <span className={darkHint}>{hint}</span>}
    </label>
  );
}

export function FormError({ message }: { message?: string }) {
  if (!message) return null;
  return (
    <p role="alert" className={darkAlertError}>
      {message}
    </p>
  );
}

export function SubmitButton({
  pending,
  disabled = false,
  label,
  pendingLabel,
  variant = "primary",
  form,
  className,
}: {
  pending: boolean;
  disabled?: boolean;
  label: string;
  pendingLabel: string;
  variant?: "primary" | "secondary" | "danger";
  form?: string;
  className?: string;
}) {
  const variantClass = {
    primary: darkBtnPrimary,
    secondary: darkBtnSecondary,
    danger: darkBtnDanger,
  }[variant];
  return (
    <button
      type="submit"
      form={form}
      disabled={pending || disabled}
      className={`w-full ${variantClass}${className ? ` ${className}` : ""}`}
    >
      {pending ? pendingLabel : label}
    </button>
  );
}
