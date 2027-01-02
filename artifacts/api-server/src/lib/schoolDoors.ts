/** A deleted (archived) school is only opened again by restoring it. */
export const SCHOOL_DELETED = { code: "school_deleted", error: "This school is deleted. Restore it from the archive first." } as const;

/** Another web address was put in between looking at the school and writing the answer. */
export const DOMAIN_CHANGED = { code: "domain_changed", error: "The domain was changed in the meantime. Reload the page and try again." } as const;
