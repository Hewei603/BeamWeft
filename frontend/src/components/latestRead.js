// A completed older request must not replace the last submitted view or clear
// its loading/error state. Used for lists whose controls remain editable.
export function createLatestRead() {
  let sequence = 0;
  return {
    cancel() { sequence += 1; },
    async run(read, {success, failure, settled}) {
      const ticket = ++sequence;
      try {
        const value = await read();
        if (ticket === sequence) success(value);
      } catch (error) {
        if (ticket === sequence) failure(error);
      } finally {
        if (ticket === sequence) settled?.();
      }
    },
  };
}
