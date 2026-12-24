import { authClient } from './auth'

/** Whether this account can prove itself with a password: one that only ever
 *  signed in through Google / Microsoft / Apple / SSO has none. Throws rather
 *  than guessing, as the iOS app does: a lookup that failed must not decide
 *  for a caller (deleting the account drops the password question on false). */
export async function accountHasPassword(): Promise<boolean> {
  const { data, error } = await authClient.listAccounts()
  if (error) throw new Error(error.message)
  return data.some((account) => account.providerId === 'credential')
}
