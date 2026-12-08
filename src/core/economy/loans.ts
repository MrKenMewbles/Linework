import type { CommandResult, LoanTierId } from '../commands';
import { ECONOMY_CONFIG, LOAN_OFFERS } from '../state';
import type { CompanyLoan, CompanyState } from '../state';
import type { FinanceManager } from './finance';

const MAX_ACTIVE_LOANS = ECONOMY_CONFIG.maxActiveLoans;

export function takeCompanyLoan(
  company: CompanyState,
  tierId: LoanTierId,
  day: number,
  nextId: () => string
): CommandResult {
  const offer = LOAN_OFFERS[tierId];
  if (!offer) return { ok: false, reason: 'Неизвестный тариф кредита' };

  if (company.loans.length >= MAX_ACTIVE_LOANS) {
    return { ok: false, reason: `Максимум ${MAX_ACTIVE_LOANS} активных кредита одновременно` };
  }
  if (company.starRating < offer.minStars) {
    return {
      ok: false,
      reason: `Требуется рейтинг компании не ниже ${offer.minStars}★`,
    };
  }
  if (company.operatingSurplusCents < offer.minOperatingSurplusCents) {
    return {
      ok: false,
      reason: 'Недостаточная операционная прибыль для этого кредита',
    };
  }

  const dailyPrincipal = Math.ceil(offer.principalCents / offer.termDays);
  const dailyInterest = Math.ceil(offer.principalCents * offer.dailyInterestRate);

  const loan: CompanyLoan = {
    id: nextId(),
    tierId,
    name: offer.name,
    originalPrincipalCents: offer.principalCents,
    remainingPrincipalCents: offer.principalCents,
    dailyInterestRate: offer.dailyInterestRate,
    dailyPaymentCents: dailyPrincipal + dailyInterest,
    daysRemaining: offer.termDays,
    takenOnDay: day,
  };

  company.loans.push(loan);
  company.cashCents += offer.principalCents;
  return { ok: true, createdId: loan.id };
}

export function repayCompanyLoanEarly(
  company: CompanyState,
  loanId: string,
  finance: FinanceManager
): CommandResult {
  const idx = company.loans.findIndex((l) => l.id === loanId);
  if (idx === -1) return { ok: false, reason: 'Кредит не найден' };
  const loan = company.loans[idx];

  if (company.cashCents < loan.remainingPrincipalCents) {
    return { ok: false, reason: 'Недостаточно средств для досрочного погашения' };
  }

  finance.recordTransaction(company, 'loanPrincipal', loan.remainingPrincipalCents);
  company.loans.splice(idx, 1);
  return { ok: true };
}

export function processDailyLoanPayments(
  company: CompanyState,
  finance: FinanceManager
): void {
  const surviving: CompanyLoan[] = [];

  for (const loan of company.loans) {
    const interest = Math.round(loan.remainingPrincipalCents * loan.dailyInterestRate);
    const scheduledPrincipal = Math.min(
      loan.remainingPrincipalCents,
      Math.ceil(loan.remainingPrincipalCents / Math.max(1, loan.daysRemaining))
    );

    if (interest > 0) {
      finance.recordTransaction(company, 'loanInterest', interest);
    }
    if (scheduledPrincipal > 0) {
      finance.recordTransaction(company, 'loanPrincipal', scheduledPrincipal);
      loan.remainingPrincipalCents = Math.max(0, loan.remainingPrincipalCents - scheduledPrincipal);
    }
    loan.daysRemaining = Math.max(0, loan.daysRemaining - 1);

    if (loan.remainingPrincipalCents > 0) {
      const nextPrincipal = Math.ceil(
        loan.remainingPrincipalCents / Math.max(1, loan.daysRemaining)
      );
      const nextInterest = Math.round(loan.remainingPrincipalCents * loan.dailyInterestRate);
      loan.dailyPaymentCents = nextPrincipal + nextInterest;
      surviving.push(loan);
    }
  }

  company.loans = surviving;
}
