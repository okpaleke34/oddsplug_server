import amqp from 'amqplib';
import { handleEmailProgressMessage } from '../controllers/admin.controller';
import config from '../utils/config';
import { getSocketIO } from '../utils/socket';
import { handleVerificationEmailMessage } from '../controllers/auth.controller';
import logger from '../utils/logger';

let channel: amqp.Channel | null = null;

export async function getChannel(queueName: string) {
  if (!channel) {
    const conn = await amqp.connect(config.rabbitMQURL);
    channel = await conn.createChannel();
    await channel.assertQueue(queueName, { durable: true });
  }
  return channel;
}

export async function publishToQueue(queueName: string, message: any) {
  const ch = await getChannel(queueName);
  console.log(queueName)
  console.log(message)
  const sent = ch.sendToQueue(queueName, Buffer.from(JSON.stringify(message)), {
    persistent: true,           // survive broker restart
    contentType: 'application/json',
  });

  if (!sent) {
    throw new Error('Message was not sent to queue');
  }
}

let isListeningToProgress = false;

export async function startEmailProgressListener() {
  if (isListeningToProgress) return;

  try {
    const conn = await amqp.connect(config.rabbitMQURL);

    // Crucial: Handle connection errors so the whole Node process doesn't die
    conn.on('error', (err) => {
      logger.error(`RabbitMQ Connection Error: ${err}`);
      isListeningToProgress = false; // Reset on failure so retry can run cleanly
    });

    conn.on('close', () => {
      isListeningToProgress = false;
      setTimeout(startEmailProgressListener, 5000);
    });

    channel = await conn.createChannel();

    const exchange = 'email_progress';
    // 1. Ensure the exchange exists
    await channel.assertExchange(exchange, 'fanout', { durable: true });

    // 2. Create a UNIQUE queue for THIS specific server instance
    // By giving it a unique name and setting exclusive: true, 
    // we ensure no other server instance can "steal" or "lock" it.
    const uid = crypto.randomUUID();
    const uniqueQueueName = `notify_q_${uid}`; 
    const q = await channel.assertQueue(uniqueQueueName, { 
      exclusive: true,
      autoDelete: true // Deletes the queue when the server shuts down
    });
    // const q = await channel.assertQueue('', { exclusive: true });

    // 3. Bind this instance's queue to the fanout exchange
    await channel.bindQueue(q.queue, exchange, '');

    isListeningToProgress = true;
    console.log('Rabbitmq waiting for email progress messages...');

    channel.consume(
      q.queue,
      (msg) => {
        if (msg) {
          try {
            const data = JSON.parse(msg.content.toString());
              if(["verification-email", "new-account-email", "reset-password-email"].includes(data.batchId)){
                handleVerificationEmailMessage(data)
              }
              else{
                handleEmailProgressMessage(data);
              }
          } catch (err) {
            logger.error(`Progress message parse error: ${err}`)
            channel.nack(msg, false, false); // Don't requeue if it's a JSON parse error
            return;
          }
          channel.ack(msg);
        }
      },
      { noAck: false }
    );

  } catch (error) {
    isListeningToProgress = false;
    logger.error(`Failed to start RabbitMQ listener. Retrying in 5s... ${error}`);
    setTimeout(startEmailProgressListener, 5000); // Self-healing!
  }
}


let isListeningToGlobalProgress = false;
export async function startGlobalNotificationListener() {
   if (isListeningToGlobalProgress) return;
  try {
    const conn = await amqp.connect(config.rabbitMQURL);
    // Crucial: Handle connection errors so the whole Node process doesn't die
    conn.on('error', (err) => {
      logger.error(`RabbitMQ Connection Error: ${err}`);
      isListeningToGlobalProgress = false; // Reset on failure so retry can run cleanly
    });
    

    conn.on('close', () => {
      isListeningToGlobalProgress = false;
      setTimeout(startGlobalNotificationListener, 5000);
    });

    channel = await conn.createChannel();
    const exchange = 'global_notification';

    // 1. Ensure the exchange exists
    await channel.assertExchange(exchange, 'fanout', { durable: true });

    // 2. Create a UNIQUE queue for THIS specific server instance
    // By giving it a unique name and setting exclusive: true, 
    // we ensure no other server instance can "steal" or "lock" it.
    const uid = crypto.randomUUID();
    const uniqueQueueName = `notify_q_${uid}`; 
    const q = await channel.assertQueue(uniqueQueueName, { 
      exclusive: true,
      autoDelete: true // Deletes the queue when the server shuts down
    });
    // const q = await channel.assertQueue('', { exclusive: true });

    // 3. Bind this instance's queue to the fanout exchange
    await channel.bindQueue(q.queue, exchange, '');

    isListeningToGlobalProgress = true;
    console.log('Rabbitmq waiting for global notification messages...');

    channel.consume(
      q.queue,
      (msg) => {
        if (msg) {
          try {
              const data = JSON.parse(msg.content.toString());
              // if(data.batchId == "verification-email"){
              //   handleVerificationEmailMessage(data)
              // }
              // else{
                const io = getSocketIO();
                const { status, message, timestamp } = data;
                // console.log("Dispatching this to web: ",data)
                const alertType = status?"success":"error"
                io.emit("global_notification", {status, message, timestamp, alertType });
              // }
          } catch (err) {
            logger.error(`Progress message parse error: ${err}`)
            channel.nack(msg, false, false); // Don't requeue if it's a JSON parse error
            return;
          }
          channel.ack(msg);
        }
      },
      { noAck: false }
    );
  } catch (error) {
    isListeningToGlobalProgress = false;
    logger.error(`Failed to start RabbitMQ listener. Retrying in 5s... ${error}`);
    setTimeout(startGlobalNotificationListener, 5000); // Self-healing!
  }
}