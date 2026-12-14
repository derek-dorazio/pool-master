/**
 * Write data for a model with a status transition table, for every column but its status
 * (#3223). Such a model's status moves only through its owner file's move functions, by a
 * declared move of its table. The owner file also exports the writes of the model's other
 * columns, typed with this, so a value that carries a status does not compile, wherever it was
 * built.
 */
export type WithoutStatus<T> = Omit<T, 'status'> & { readonly status?: never };
