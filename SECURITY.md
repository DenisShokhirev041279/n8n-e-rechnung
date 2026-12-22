# Security

Found a security problem in these workflows? Please report it privately: open the **Security** tab of this repository and choose **Report a vulnerability**. Please do not open a public issue first, and please use made-up invoices, never real ones.

I answer in English, German or Russian.

## What the workflows do and do not protect against

- They warn when a supplier's bank details change. They are a safety net, not proof that an invoice is genuine: check new bank details by phone, on a number you already know.
- The check reads the structured invoice data. It does not compare it with what is printed on the page of a ZUGFeRD PDF.
- The first invoice from a supplier has no history to compare with. It gets status "ok" with a note, not a stop. "ok" means the checks found nothing, not that a person approved the bank details. After that, every bank account that is new for the supplier goes to a person.
- Bank details in free text are found on a best-effort basis.
