import { Request, Response } from 'express';
import EmailUnsubscribeService, { validUnsubscribeToken } from '../services/email-unsubscribe.service';
import { confirmSnsSubscription, SnsMessage, verifySnsMessage } from '../services/sns.service';
import { handleSesEvent } from '../services/ses-events.service';
import config from '../utils/config';
import logger from '../utils/logger';

const BAD_LINK = 'This unsubscribe link is not valid. Please use the link from your latest Oddsplug email.';

// The unsubscribe page on the website (oddsplug.com/unsubscribe) sends { e, t, b }
export const unsubscribe = async (req: Request, res: Response) => {
  const { e, t, b } = req.body ?? {};
  if (!validUnsubscribeToken(e, t)) return res.status(400).json({ status: false, message: BAD_LINK });
  try {
    await new EmailUnsubscribeService().unsubscribe(String(e), 'link', b);
    res.json({ status: true, message: 'You are unsubscribed. You will no longer get Oddsplug news emails.' });
  } catch (err) {
    logger.error(`Unsubscribe failed: ${err}`);
    res.status(500).json({ status: false, message: 'We could not unsubscribe you right now. Please try again.' });
  }
};

export const resubscribe = async (req: Request, res: Response) => {
  const { e, t } = req.body ?? {};
  if (!validUnsubscribeToken(e, t)) return res.status(400).json({ status: false, message: BAD_LINK });
  try {
    await new EmailUnsubscribeService().resubscribe(String(e));
    res.json({ status: true, message: 'You are subscribed again. Welcome back!' });
  } catch (err) {
    logger.error(`Resubscribe failed: ${err}`);
    res.status(500).json({ status: false, message: 'We could not subscribe you again right now. Please try again.' });
  }
};

// The mail app's own "Unsubscribe" button (Gmail, Apple Mail, Yahoo): a POST to the
// List-Unsubscribe address, with the link values in the query (RFC 8058)
export const unsubscribeOneClick = async (req: Request, res: Response) => {
  const { e, t, b } = req.query;
  if (!validUnsubscribeToken(e, t)) return res.status(400).type('text').send(BAD_LINK);
  try {
    await new EmailUnsubscribeService().unsubscribe(String(e), 'one-click', b);
    res.type('text').send('Unsubscribed');
  } catch (err) {
    logger.error(`One-click unsubscribe failed: ${err}`);
    res.status(500).type('text').send('Please try again later');
  }
};

// SES bounce and complaint reports, delivered by Amazon SNS (configuration set -> SNS topic -> here).
// Every message is checked: AWS's signature, and our own topic. Answers 200 only when handled,
// so SNS retries a report that could not be saved.
export const sesEvents = async (req: Request, res: Response) => {
  let message: SnsMessage;
  try {
    message = typeof req.body === 'string' ? JSON.parse(req.body) : req.body;
  } catch {
    return res.status(400).type('text').send('Not JSON');
  }
  if (message?.TopicArn !== config.sesEventsTopicArn) {
    logger.error(`SES events: refused a message from another topic (${String(message?.TopicArn ?? 'none').slice(0, 120)})`);
    return res.status(403).type('text').send('Unknown topic');
  }
  if (!(await verifySnsMessage(message))) {
    logger.error('SES events: refused a message with an invalid signature');
    return res.status(403).type('text').send('Invalid signature');
  }
  try {
    if (message.Type === 'SubscriptionConfirmation') {
      await confirmSnsSubscription(message);
      logger.info(`SES events: subscribed to ${message.TopicArn}`);
    } else if (message.Type === 'Notification') {
      await handleSesEvent(JSON.parse(message.Message));
    }
    res.type('text').send('OK');
  } catch (err) {
    logger.error(`SES events: could not handle a ${message.Type}: ${err}`);
    res.status(500).type('text').send('Try again');
  }
};
