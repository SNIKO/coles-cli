export interface Product {
  id: string
  name: string
  brand: string | null
  url: string | null
  packSize: string | null
  price: number | null
  unitPrice: UnitPrice | null
  promotion: Promotion | null
  ingredients: string | null
  allergens: string | null
  nutrition: Nutrition | null
  upstreamUpdatedAt: string | null
}

export interface UnitPrice {
  amount: number | null
  quantity: number | null
  unit: string | null
  text: string | null
}

export interface Promotion {
  type: string | null
  specialType: string | null
  label: string | null
  terms: string | null
  wasPrice: number | null
  savings: string | null
  multibuy: Record<string, unknown> | null
}

export interface Nutrition {
  servingSize: string | null
  servingsPerPack: string | null
  perServing: Nutrient[] | null
  per100: Nutrient[] | null
  per100Label: string | null
  dailyIntakeNote: string | null
}

export interface Nutrient {
  name: string
  value: string | null
  dailyIntake: string | null
}

export interface SearchPage {
  page: number
  pageSize: number
  total: number
  hasMore: boolean
  products: Product[]
}

export class ColesError extends Error {
  constructor(
    readonly code: string,
    message: string,
  ) {
    super(message)
  }
}
