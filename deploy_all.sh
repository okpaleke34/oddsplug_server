#!/bin/bash

# ---------------------------------------
# Oddsplug Master Deploy — Deploy All Servers
# ---------------------------------------

echo ""
echo "===================================================="
echo "   Oddsplug — Choose Deployment Target"
echo "===================================================="
echo ""
echo "   1) Deploy to Namecheap (Express.js)"
echo "   2) Deploy to VPS (Docker)"
echo "   3) Deploy to BOTH (Namecheap + VPS)"
echo ""
read -p "Enter your choice (1/2/3): " choice

case $choice in
    1)
        echo -e "\nDeploying to Namecheap server...\n"
        ./deploy_to_namecheap.sh
        ;;
    2)
        echo -e "\nDeploying to VPS (Docker)...\n"
        ./deploy_to_vps.sh
        ;;
    3)
        echo -e "\nDeploying to Namecheap...\n"
        ./deploy_to_namecheap.sh
        echo -e "\nDeploying to VPS (Docker)...\n"
        ./deploy_to_vps.sh
        echo -e "\nALL SERVERS UPDATED SUCCESSFULLY!\n"
        ;;
    *)
        echo "Invalid choice. Exiting."
        exit 1
        ;;
esac