export interface Branch {
  id: string;
  name: string;
  address: string;
  phone: string;
  manager: string;
  status: 'active' | 'inactive';
}

export interface BranchFormData {
  name: string;
  address: string;
  phone: string;
  /** Optional — a branch does not need a named manager. */
  manager: string;
  status: 'active' | 'inactive';
  /**
   * Add form / edit-without-login: whether to create a branch login.
   * Defaults on when adding a branch, off when editing one that has none.
   */
  createLogin: boolean;
  /** Edit form: the branch already has a login, so the fields edit it. */
  hasLogin: boolean;
  loginEmail: string;
  /** Always starts empty; never prefilled. Empty on edit keeps the current password. */
  loginPassword: string;
  loginConfirmPassword: string;
  /** Whether the (new or existing) login account is enabled. */
  loginEnabled: boolean;
}

export const emptyBranchFormData: BranchFormData = {
  name: '',
  address: '',
  phone: '',
  manager: '',
  status: 'active',
  createLogin: true,
  hasLogin: false,
  loginEmail: '',
  loginPassword: '',
  loginConfirmPassword: '',
  loginEnabled: true,
};
