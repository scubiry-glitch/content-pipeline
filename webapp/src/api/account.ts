import client from './client';

export interface AccountProfile {
  id: string;
  name: string;
}

/** 登录账号自己的资料（昵称）。与 /api/auth/me 返回的 user.name 是同一字段。 */
export const accountApi = {
  updateProfile: (name: string) =>
    client
      .patch<{ data: AccountProfile; meta: import('../shared/viewMeta').ViewMeta }>('/account/profile', { name })
      .then(r => r.data),
};
