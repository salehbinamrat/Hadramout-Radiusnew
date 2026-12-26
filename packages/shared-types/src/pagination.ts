/**
 * Shared pagination & Aden timezone date-filter query contracts (Phase 24).
 */

export interface PageQueryParams {
  page?: number;
  limit?: number;
  search?: string;
  sortBy?: string;
  sortOrder?: 'asc' | 'desc';
}

export interface AdenDateRangeQuery {
  /** YYYY-MM-DD in Asia/Aden timezone */
  dateFrom?: string;
  /** YYYY-MM-DD in Asia/Aden timezone */
  dateTo?: string;
  /** Single creation day YYYY-MM-DD in Asia/Aden timezone */
  createdDay?: string;
}

export interface PageMeta {
  page: number;
  limit: number;
  total: number;
  totalPages: number;
  hasNext: boolean;
  hasPrev: boolean;
}
