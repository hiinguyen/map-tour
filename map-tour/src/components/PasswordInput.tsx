import { useState } from 'react';

export interface PasswordInputProps {
  id: string;
  value: string;
  onChange: (nextValue: string) => void;
  autoComplete?: string;
  required?: boolean;
  placeholder?: string;
  minLength?: number;
  maxLength?: number;
}

/**
 * Accessible password input with an explicit "Hiện mật khẩu" / "Ẩn mật khẩu" toggle
 * button (`aria-pressed`) that preserves the input value across toggles.
 */
export function PasswordInput({
  id,
  value,
  onChange,
  autoComplete = 'current-password',
  required = false,
  placeholder = 'Nhập mật khẩu',
  minLength,
  maxLength,
}: PasswordInputProps) {
  const [visible, setVisible] = useState(false);

  return (
    <div className="iam-password-wrap">
      <input
        id={id}
        type={visible ? 'text' : 'password'}
        className="iam-input iam-password-wrap__input"
        autoComplete={autoComplete}
        required={required}
        minLength={minLength}
        maxLength={maxLength}
        value={value}
        onChange={(e) => onChange(e.target.value)}
        placeholder={placeholder}
      />
      <button
        type="button"
        className="iam-password-toggle"
        aria-pressed={visible}
        onClick={() => setVisible((prev) => !prev)}
      >
        {visible ? 'Ẩn mật khẩu' : 'Hiện mật khẩu'}
      </button>
    </div>
  );
}
