export class NotFoundError extends Error {}
export class ValidationError extends Error {}
export class UnauthorizedError extends Error {}
// 403 : on sait QUI tu es (jeton valide), mais tu n'as pas le DROIT de faire ça.
export class ForbiddenError extends Error {}
// 409 : la demande est valide, mais l'état de la ressource ne le permet plus (déjà traitée).
export class ConflictError extends Error {}