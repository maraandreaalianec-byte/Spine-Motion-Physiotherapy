async function finishManagedPassword(page, temporaryPassword) {
    if (!temporaryPassword) return;
    const password = temporaryPassword + ' changed';
    await page.getByLabel('New password', { exact: true }).fill(password);
    await page.getByLabel('Confirm new password', { exact: true }).fill(password);
    await page.getByRole('button', { name: 'Save Password & Continue', exact: true }).click();
}

module.exports = { finishManagedPassword };
