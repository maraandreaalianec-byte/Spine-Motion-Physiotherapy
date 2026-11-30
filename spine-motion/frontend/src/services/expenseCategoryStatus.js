import modules from './modules.json' with { type: 'json' };

export const expenseCategoryStatuses = modules.categories.fields
    .find(field => field.key === 'status').ref.split(',');

export function expenseCategoryStatus(category) {
    if (expenseCategoryStatuses.includes(category?.status)) return category.status;
    return category?.active === false ? 'Inactive' : 'Active';
}

export function isExpenseCategoryAvailable(category) {
    return expenseCategoryStatus(category) === 'Active';
}
