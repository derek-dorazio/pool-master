import type { Prisma, PrismaClient } from '@prisma/client';
import type { EmailChangeRepositories, EmailChangeTransaction, EmailChangeUndoTokenIssue } from '@poolmaster/shared/db';
import { recordEmailMessages } from './prisma-email-message-repository';
import { PrismaUserRepository } from './prisma-user-repository';

/** Binds an email change, its undo link and the notice's outbox write to one Prisma transaction per `run` (#2680). */
export class PrismaEmailChangeTransaction implements EmailChangeTransaction {
  constructor(private readonly prisma: PrismaClient) {}

  run<T>(work: (repos: EmailChangeRepositories) => Promise<T>): Promise<T> {
    return this.prisma.$transaction(async (tx) => work({
      users: new PrismaUserRepository(tx),
      undoTokens: { issue: (token) => issueUndoToken(tx, token) },
      emails: { recordMany: (inputs) => recordEmailMessages(tx, inputs) },
    }));
  }
}

/** Due: retention: the user's undo links older than the kept window are deleted as a new one is issued. */
async function issueUndoToken(tx: Prisma.TransactionClient, token: EmailChangeUndoTokenIssue): Promise<void> {
  const { pruneBefore, ...row } = token;
  await tx.emailChangeUndoToken.deleteMany({ where: { userId: token.userId, createdAt: { lt: pruneBefore } } });
  await tx.emailChangeUndoToken.create({ select: { id: true }, data: row });
}
