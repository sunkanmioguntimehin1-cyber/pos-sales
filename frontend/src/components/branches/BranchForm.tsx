'use client';
import { Controller, UseFormReturn, useWatch } from 'react-hook-form';
import { IconStore } from '@/components/ui/Icons';
import { BranchFormData } from './types';
import { SectionBar, formLabelCls } from '@/components/shared/SectionBar';
import { PasswordField } from '@/components/shared/PasswordField';

interface BranchFormProps {
  control: UseFormReturn<BranchFormData>['control'];
  errors: UseFormReturn<BranchFormData>['formState']['errors'];
  /** The head office can never be taken offline, so the control is locked. */
  isHeadOffice?: boolean;
  mode?: 'add' | 'edit';
  /**
   * Whether to show the Branch login section. The quick-add from Transfers
   * hides it: that screen's handler only creates the branch, so offering
   * login fields there would silently drop the credentials entered.
   */
  showLogin?: boolean;
}

const inputCls = "w-full h-9 px-3 bg-[var(--surface-2)] border border-[var(--border-strong)] rounded-lg text-[var(--text)] text-[13px] placeholder:text-subtle outline-none focus:border-[var(--primary)] transition-all";
const inputErrorCls = "w-full h-9 px-3 bg-[var(--surface-2)] border border-[var(--danger)] rounded-lg text-[var(--text)] text-[13px] placeholder:text-subtle outline-none focus:border-[var(--danger)] transition-all";
const labelCls = formLabelCls;
const selectCls = "w-full h-9 px-3 bg-[var(--surface-2)] border border-[var(--border-strong)] rounded-lg text-muted text-[13px] outline-none focus:border-[var(--primary)] transition-all appearance-none cursor-pointer pr-7 bg-[image:url('data:image/svg+xml;utf8,<svg xmlns=%22http://www.w3.org/2000/svg%22 width=%2212%22 height=%2212%22 viewBox=%220 0 24 24%22 fill=%22none%22 stroke=%22%2364748B%22 stroke-width=%222%22><path d=%22M6 9l6 6 6-6%22/></svg>')] bg-no-repeat bg-[position:right_10px_center]";
const textareaCls = "w-full h-20 px-3 py-2 bg-[var(--surface-2)] border border-[var(--border-strong)] rounded-lg text-[var(--text)] text-[13px] placeholder:text-subtle outline-none focus:border-[var(--primary)] transition-all resize-none";
const errorCls = "text-[11px] text-[var(--danger)] mt-1 block";
const hintCls = "text-[11px] text-subtle mt-1 block";
const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

function ToggleField({
  control,
  name,
  title,
  hint,
}: {
  control: BranchFormProps['control'];
  name: 'createLogin' | 'loginEnabled';
  title: string;
  hint: string;
}) {
  return (
    <Controller
      name={name}
      control={control}
      render={({ field }) => (
        <label className="flex items-start gap-3 rounded-lg border border-[var(--border-strong)] bg-[var(--surface-2)] px-3 py-3 cursor-pointer">
          <input
            type="checkbox"
            checked={field.value}
            onChange={e => field.onChange(e.target.checked)}
            className="mt-0.5 w-4 h-4 accent-[var(--primary)] cursor-pointer"
          />
          <span>
            <span className="block text-[13px] font-semibold text-[var(--text)]">{title}</span>
            <span className="block text-[11px] text-subtle mt-0.5">{hint}</span>
          </span>
        </label>
      )}
    />
  );
}

export function BranchForm({
  control,
  errors,
  isHeadOffice = false,
  mode = 'add',
  showLogin = true,
}: BranchFormProps) {
  const createLogin = useWatch({ control, name: 'createLogin' });
  const hasLogin = useWatch({ control, name: 'hasLogin' });
  // The login fields are live when editing an existing login or when the
  // create toggle is on. Validators below read the same flags from the form
  // values, so a toggled-off section never blocks saving.
  const loginActive = showLogin && (hasLogin || createLogin);
  const loginIsNew = !hasLogin;

  return (
    <div className="flex flex-col gap-4">
      <SectionBar title="Branch details" />
      {isHeadOffice && (
        <div className="flex items-center gap-2 rounded-lg border border-violet-500/30 bg-violet-500/10 px-3 py-2 text-[11px] text-violet-400">
          <IconStore size={13} />
          Head office receives all new stock and can never be deactivated.
        </div>
      )}

      <div>
        <label className={labelCls}>Branch Name *</label>
        <Controller
          name="name"
          control={control}
          rules={{ required: 'Branch name is required' }}
          render={({ field }) => (
            <>
              <input
                {...field}
                type="text"
                className={errors.name ? inputErrorCls : inputCls}
                placeholder="Enter branch name"
              />
              {errors.name && <span className={errorCls}>{errors.name.message}</span>}
            </>
          )}
        />
      </div>

      <div>
        <label className={labelCls}>Type</label>
        <div className={`${inputCls} flex items-center text-muted cursor-not-allowed opacity-80`}>
          {isHeadOffice ? 'Head office' : 'Branch'}
        </div>
        <span className={hintCls}>
          {isHeadOffice
            ? 'The head office is fixed and cannot be changed.'
            : 'New locations are always branches; the head office is set up once.'}
        </span>
      </div>

      <div>
        <label className={labelCls}>Address</label>
        <Controller
          name="address"
          control={control}
          render={({ field }) => (
            <textarea
              {...field}
              className={textareaCls}
              placeholder="Enter full address"
            />
          )}
        />
      </div>

      <div>
        <label className={labelCls}>Phone Number</label>
        <Controller
          name="phone"
          control={control}
          render={({ field }) => (
            <input
              {...field}
              type="tel"
              className={inputCls}
              placeholder="Enter phone number"
            />
          )}
        />
      </div>

      <div>
        <label className={labelCls}>Manager Name (optional)</label>
        <Controller
          name="manager"
          control={control}
          render={({ field }) => (
            <input
              {...field}
              type="text"
              className={inputCls}
              placeholder="Enter manager name (optional)"
            />
          )}
        />
      </div>

      {showLogin && (
        <>
          <SectionBar title="Branch login" />
          {hasLogin ? (
            <p className="text-[11px] text-subtle -mt-2">
              This branch signs in with the account below — a shared login for
              this location, not a staff member. Change the email, set a
              new password, or disable the login here.
            </p>
          ) : (
            <ToggleField
              control={control}
              name="createLogin"
              title={mode === 'add' ? 'Create a login for this branch' : 'Add a login for this branch'}
              hint="A shared account tied to this branch, with cashier-level access to sell and view at this location only. It is not a staff member."
            />
          )}

          {loginActive && (
            <>
              <div>
                <label className={labelCls}>Login Email *</label>
                <Controller
                  name="loginEmail"
                  control={control}
                  rules={{
                    validate: (value, formValues) => {
                      if (!formValues.hasLogin && !formValues.createLogin) return true;
                      if (!value?.trim()) return 'Login email is required';
                      if (!EMAIL_PATTERN.test(value.trim())) return 'Enter a valid email address';
                      return true;
                    },
                  }}
                  render={({ field }) => (
                    <>
                      <input
                        {...field}
                        type="email"
                        autoComplete="off"
                        className={errors.loginEmail ? inputErrorCls : inputCls}
                        placeholder="e.g. ikeja@yourshop.com"
                      />
                      {errors.loginEmail && <span className={errorCls}>{errors.loginEmail.message}</span>}
                    </>
                  )}
                />
              </div>

              <div>
                <label className={labelCls}>
                  {loginIsNew ? 'Password *' : 'New Password (leave blank to keep current)'}
                </label>
                <Controller
                  name="loginPassword"
                  control={control}
                  rules={{
                    validate: (value, formValues) => {
                      if (!formValues.hasLogin && !formValues.createLogin) return true;
                      if (!value) {
                        if (!formValues.hasLogin) return 'Password is required';
                        if (formValues.loginConfirmPassword) return 'Enter the new password';
                        return true;
                      }
                      if (value.length < 6) return 'Password must be at least 6 characters';
                      return true;
                    },
                  }}
                  render={({ field }) => (
                    <>
                      <PasswordField
                        {...field}
                        autoComplete="new-password"
                        className={errors.loginPassword ? inputErrorCls : inputCls}
                        placeholder={loginIsNew ? 'At least 6 characters' : 'Leave blank to keep current password'}
                      />
                      {errors.loginPassword && <span className={errorCls}>{errors.loginPassword.message}</span>}
                    </>
                  )}
                />
              </div>

              <div>
                <label className={labelCls}>
                  {loginIsNew ? 'Confirm Password *' : 'Confirm New Password'}
                </label>
                <Controller
                  name="loginConfirmPassword"
                  control={control}
                  rules={{
                    validate: (value, formValues) => {
                      if (!formValues.hasLogin && !formValues.createLogin) return true;
                      if (!formValues.loginPassword && !value) {
                        return formValues.hasLogin ? true : 'Confirm the password';
                      }
                      if (value !== formValues.loginPassword) return 'Passwords do not match';
                      return true;
                    },
                  }}
                  render={({ field }) => (
                    <>
                      <PasswordField
                        {...field}
                        autoComplete="new-password"
                        className={errors.loginConfirmPassword ? inputErrorCls : inputCls}
                        placeholder="Repeat the password"
                      />
                      {errors.loginConfirmPassword && (
                        <span className={errorCls}>{errors.loginConfirmPassword.message}</span>
                      )}
                    </>
                  )}
                />
              </div>

              <ToggleField
                control={control}
                name="loginEnabled"
                title="Login enabled"
                hint="A disabled login cannot sign in. The branch and its stock are unaffected."
              />
            </>
          )}
        </>
      )}

      <SectionBar title="Status" />
      <div>
        <label className={labelCls}>Status *</label>
        <Controller
          name="status"
          control={control}
          render={({ field }) => (
            <select
              {...field}
              disabled={isHeadOffice}
              className={`${selectCls} disabled:opacity-50 disabled:cursor-not-allowed`}
            >
              <option value="active">Active</option>
              <option value="inactive">Inactive</option>
            </select>
          )}
        />
      </div>
    </div>
  );
}
