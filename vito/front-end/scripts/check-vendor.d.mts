export type VendorCheckResult = {
  ok: boolean
  problems: string[]
  checked: number
  handEdits?: number
}

export declare function checkVendor(root?: string): VendorCheckResult
